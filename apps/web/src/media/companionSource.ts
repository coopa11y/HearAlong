import { mediaServerApiUrl } from "../api/mediaServerUrl.js";
import { ignoreExpectedPlayAbort, requiresPlaybackGesture, waitForMetadata } from "./playbackSupport.js";

const hlsType = "application/vnd.apple.mpegurl";
const maxDurationMs = 24 * 60 * 60 * 1_000;
export type SourceMode = "segmented" | "file";
type SourceOptions = {
  sessionId: string;
  itemId: string;
  playbackTarget?: string | undefined;
  generation?: string | undefined;
  streamIndex: number | null;
  durationMs: number;
  targetSeconds: number;
  paused: boolean;
  forceFile: boolean;
  signal: AbortSignal;
  keep: (dispose: () => void) => void;
  onSegmentFailure: () => void;
};

function audioUrl(playlist: boolean, options: SourceOptions): string {
  const query = new URLSearchParams({ sessionId: options.sessionId, itemId: options.itemId });
  if (options.playbackTarget) query.set("playbackTarget", options.playbackTarget);
  if (options.generation) query.set("generation", options.generation);
  if (options.streamIndex !== null) query.set("streamIndex", String(options.streamIndex));
  if (playlist) query.set("startMs", String(Math.floor(options.targetSeconds * 1_000)));
  const path = playlist ? "playlist.m3u8" : "file.m4a";
  return mediaServerApiUrl(`/api/audio/${path}?${query}#t=${options.targetSeconds.toFixed(3)}`);
}

function attachNative(audio: HTMLAudioElement, options: SourceOptions): void {
  audio.src = audioUrl(true, options);
  audio.load();
}

// Use the transmuxer on MediaSource browsers so the first fetch is at the
// join position. Leave native mobile playback to the media presentation stack.
async function attachSegments(audio: HTMLAudioElement, options: SourceOptions, fail: () => void): Promise<() => void> {
  const url = audioUrl(true, options);
  const { default: Hls } = await import("hls.js/light");
  options.signal.throwIfAborted();
  if (!Hls.isSupported()) {
    if (!audio.canPlayType(hlsType)) throw new Error("This browser does not support segmented companion audio.");
    attachNative(audio, options);
    return () => undefined;
  }
  const hls = new Hls({
    startPosition: options.targetSeconds,
    defaultAudioCodec: "mp4a.40.2",
    maxBufferLength: 24,
    maxMaxBufferLength: 36,
    backBufferLength: 24,
  });
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (data.fatal) fail();
  });
  try {
    hls.attachMedia(audio);
    hls.loadSource(url.slice(0, url.indexOf("#")));
  } catch (error) {
    hls.destroy();
    throw error;
  }
  return () => hls.destroy();
}

async function playable(audio: HTMLAudioElement, paused: boolean, signal: AbortSignal, timeout?: number) {
  const ready = waitForMetadata(audio, signal, timeout);
  const play = ignoreExpectedPlayAbort(audio.play());
  if (paused) audio.pause();
  await Promise.all([ready, play]);
}

async function segmentedSource(audio: HTMLAudioElement, options: SourceOptions) {
  const earlyFailure = new AbortController();
  let ready = false;
  const fail = () => {
    if (ready) options.onSegmentFailure();
    else earlyFailure.abort(new Error("Segmented companion audio could not load."));
  };
  let detach: (() => void) | undefined;
  const dispose = () => {
    audio.removeEventListener("error", fail);
    detach?.();
    detach = undefined;
  };
  audio.addEventListener("error", fail);
  try {
    // Native HLS must call play in the original gesture stack (not after an
    // import or other async work) so mobile autoplay rules keep working.
    if (
      audio.canPlayType(hlsType) &&
      ("webkitSetPresentationMode" in HTMLVideoElement.prototype || !("MediaSource" in window))
    ) {
      attachNative(audio, options);
    } else {
      detach = await attachSegments(audio, options, fail);
    }
    options.signal.throwIfAborted();
    options.keep(dispose);
    await playable(audio, options.paused, AbortSignal.any([options.signal, earlyFailure.signal]), 12_000);
    ready = true;
  } catch (error) {
    dispose();
    throw error;
  }
}

export async function loadCompanionSource(audio: HTMLAudioElement, options: SourceOptions): Promise<SourceMode> {
  if (!options.forceFile && options.durationMs > 0 && options.durationMs <= maxDurationMs) {
    try {
      await segmentedSource(audio, options);
      return "segmented";
    } catch (error) {
      options.signal.throwIfAborted();
      if (requiresPlaybackGesture(error)) throw error;
    }
  }
  audio.src = audioUrl(false, options);
  audio.load();
  await playable(audio, options.paused, options.signal);
  return "file";
}
