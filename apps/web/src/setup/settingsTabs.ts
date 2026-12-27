import type { SetupStep } from "@hearalong/shared";

export type SettingsTab =
  SetupStep | "arr-integration" | "library" | "playback" | "accounts" | "history" | "plugins" | "diagnostics";

export const settingsTabs: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: "security", label: "Owner security" },
  { id: "emby", label: "Media servers" },
  { id: "companion-audio", label: "Companion audio" },
  { id: "accounts", label: "Users and access" },
  { id: "plugins", label: "Plugins" },
  { id: "library", label: "Library" },
  { id: "diagnostics", label: "Diagnostics" },
];

export const defaultAdminSettingsTab: SettingsTab = "emby";

export const settingsSections: Record<SettingsTab, { tab: SettingsTab; title: string; description: string }> = {
  playback: {
    tab: "playback",
    title: "Playback preferences",
    description: "Language, companion audio, and what happens when an episode ends.",
  },
  library: {
    tab: "library",
    title: "Library refresh",
    description: "Check all servers for changes to media details and companion tracks.",
  },
  media: {
    tab: "emby",
    title: "Primary media folders",
    description: "Find the original video inside HearAlong for this media server.",
  },
  "companion-audio": {
    tab: "companion-audio",
    title: "Audio sources",
    description: "Select one or more places to get companion tracks.",
  },
  emby: { tab: "emby", title: "Media server", description: "Connect or test Emby, Jellyfin, or Plex." },
  access: {
    tab: "emby",
    title: "Profiles and devices",
    description: "Choose the media-server profile and playback devices.",
  },
  "arr-integration": {
    tab: "plugins",
    title: "Radarr and Sonarr",
    description: "Optional connections for movies and TV.",
  },
  review: { tab: "emby", title: "Media servers", description: "" },
  accounts: {
    tab: "accounts",
    title: "HearAlong accounts",
    description: "Manage administrators, listeners, and their access.",
  },
  plugins: {
    tab: "plugins",
    title: "Optional plugins",
    description: "See which Compose plugins are connected and choose when to run them.",
  },
  diagnostics: {
    tab: "diagnostics",
    title: "Diagnostics",
    description: "Run read-only installation checks and get a next step for each result.",
  },
  security: { tab: "history", title: "Owner security", description: "Change the owner username or password." },
  history: {
    tab: "history",
    title: "Listening history",
    description: "Review or clear your recent listening activity.",
  },
};

export function settingsTab(value: string | null | undefined): SettingsTab {
  return value && Object.hasOwn(settingsSections, value) ? (value as SettingsTab) : "playback";
}
