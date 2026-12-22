import type { SetupStatus, SetupStep } from "./index.js";
import type { MediaProvider, MediaServerSummary } from "./media-server.js";

/** Setup capabilities, not a promise that a particular receiver supports remote commands. */
export interface ProviderCapabilities {
  credential: "api-key" | "server-token";
  libraryAccess: "profile" | "token";
  listenerProfile: "server-user" | "linked-account";
  defaultHttpPort: number;
}

const profileAccess: ProviderCapabilities = {
  credential: "api-key",
  libraryAccess: "profile",
  listenerProfile: "server-user",
  defaultHttpPort: 8096,
};

export const providerCapabilities: Record<MediaProvider, ProviderCapabilities> = {
  emby: profileAccess,
  jellyfin: profileAccess,
  plex: {
    credential: "server-token",
    libraryAccess: "token",
    listenerProfile: "linked-account",
    defaultHttpPort: 32400,
  },
};

export type SetupAction = "owner" | "connection" | "access" | "folders" | "audio-sources" | "finish";

export interface ProviderReadiness {
  /** HearAlong's connection key, not a media server's private identifier. */
  serverId: string;
  provider: MediaProvider | null;
  capabilities: ProviderCapabilities | null;
  nextAction: SetupAction | null;
}

// Keep the persisted names and old browser responses at this compatibility boundary.
const required = [
  ["security", "owner"],
  ["emby", "connection"],
  ["access", "access"],
  ["media", "folders"],
  ["companion-audio", "audio-sources"],
] as const satisfies ReadonlyArray<readonly [SetupStep, SetupAction]>;

function nextAction(
  mode: SetupStatus["mode"],
  completed: readonly SetupStep[],
  server?: MediaServerSummary,
): SetupAction | null {
  if (mode === "setup") return required.find(([step]) => !completed.includes(step))?.[1] ?? "finish";
  if (!server || server.ready) return null;
  return server.nextStep === "media" ? "folders" : "access";
}

export function providerReadiness(
  mode: SetupStatus["mode"],
  completed: readonly SetupStep[],
  server?: MediaServerSummary,
): ProviderReadiness {
  return {
    serverId: server?.id ?? "default",
    provider: server?.provider ?? null,
    capabilities: server ? providerCapabilities[server.provider] : null,
    nextAction: nextAction(mode, completed, server),
  };
}

/** The first-party client can also read a status sent before readiness was added. */
export function setupAction(status: SetupStatus, serverId: string): SetupAction | null {
  if (status.locked || status.account?.role === "listener") return null;
  if (status.readiness?.serverId === serverId) return status.readiness.nextAction;
  const server = status.mediaServers?.find(row => row.id === serverId);
  return nextAction(status.mode, status.completedSteps, server);
}
