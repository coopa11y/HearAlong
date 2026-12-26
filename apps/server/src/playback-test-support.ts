import type { EmbySession } from "./emby.js";
import { embyConnection } from "./emby-connection.js";
import { playbackEdition, playbackTarget } from "./playback-edition.js";

export function receiver(Id: string, itemId: string, path = "/fixture/movie.mkv") {
  const source = {
    Id: "edition",
    Path: path,
    MediaStreams: [
      { Index: 0, Type: "Audio", Language: "eng" },
      { Index: 1, Type: "Audio", Language: "spa" },
    ],
  };
  return {
    Id,
    DeviceId: "stable-id",
    sampledAt: performance.now(),
    PlayState: { MediaSourceId: source.Id, AudioStreamIndex: 0, PositionTicks: 0, IsPaused: false },
    NowPlayingItem: { Id: itemId, MediaSources: [source] },
  };
}

export async function receiverTarget(session: EmbySession) {
  const connection = embyConnection();
  return playbackTarget(connection, session, await playbackEdition(session, connection, true));
}
