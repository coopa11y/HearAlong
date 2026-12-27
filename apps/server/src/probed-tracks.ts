import { isDescribedTrack, type AudioStreamOption } from "@hearalong/shared";

export interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  tags?: Record<string, string>;
  disposition?: Record<string, number>;
}

export function selectAdStream(streams: ProbeStream[]): ProbeStream | null {
  const audio = streams.filter(stream => stream.codec_type === "audio");
  const ranked = audio
    .map(stream => {
      const title = stream.tags?.title ?? "";
      const visualImpaired = stream.disposition?.visual_impaired === 1;
      const titleMatches = isDescribedTrack(title);
      return { stream, score: (visualImpaired ? 4 : 0) + (titleMatches ? 2 : 0) };
    })
    .sort((left, right) => right.score - left.score);
  const best = ranked[0];
  if (!best || (best.score === 0 && audio.length > 1)) {
    return null;
  }
  return best.stream;
}

export function probeAudioStreamOptions(streams: ProbeStream[]): AudioStreamOption[] {
  return streams
    .filter(stream => stream.codec_type === "audio")
    .map(stream => {
      const title = stream.tags?.title ?? "";
      const language = stream.tags?.language ?? null;
      const audioDescription = isDescribedTrack(title, stream.disposition?.visual_impaired === 1);
      return {
        index: stream.index,
        label: title || `${language ?? "Unknown language"} ${stream.codec_name?.toUpperCase() ?? "audio"}`,
        language,
        audioDescription,
      };
    });
}
