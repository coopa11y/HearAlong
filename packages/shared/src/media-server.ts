import type { MediaProvider } from "./index.js";

export interface MediaServerSummary {
  id: string;
  name: string;
  provider: MediaProvider;
  url?: string; // Shown to administrators only.
  ready: boolean;
  nextStep?: "access" | "media";
}
