import { createContext } from "react";

export const listeningLabels = {
  idle: "",
  connecting: "Connecting headphones…",
  reconnecting: "Reconnecting to TV",
  interrupted: "Resume headphone audio in Now playing",
  suspended: "Headphone audio interrupted by this device",
  resuming: "Resuming headphone audio…",
  waiting: "Waiting for playback",
  confirm: "Choose whether to continue listening",
  paused: "Headphone audio paused",
  listening: "Listening on this device",
};

export type ListeningState = keyof typeof listeningLabels;
export const ListeningContext = createContext<{ state: ListeningState; onNowPlaying: () => void }>({
  state: "idle",
  onNowPlaying: () => undefined,
});
