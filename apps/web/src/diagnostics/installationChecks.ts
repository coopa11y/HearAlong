import {
  mediaProviderName,
  pluginCapabilities,
  type PluginCapability,
  type PluginSettings,
  type SetupStatus,
} from "@hearalong/shared";
import { hearAlongFetch } from "../api/request.js";
import { setupApi } from "../api/setupApi.js";

type Outcome = "Passed" | "Needs attention" | "Not checked";
type CheckInfo = {
  id: string;
  label: string;
  supportLabel?: string;
  description: string;
  section?: "emby" | "plugins";
  guide?: string;
};

export type InstallationCheck = CheckInfo &
  (
    | { kind: "app" }
    | { kind: "media"; serverId: string }
    | { kind: "plugin"; capability: PluginCapability }
    | { kind: "unavailable" }
  );

export type CheckResult = { outcome: Outcome; message: string; detail?: string; checkedAt: Date };

const troubleshooting = "/docs/troubleshooting.html";

export function installationChecks(status: SetupStatus): InstallationCheck[] {
  const draft = status.draft.emby;
  const servers = (
    status.mediaServers ??
    (draft.url && draft.apiKeyConfigured
      ? [{ id: "default", name: draft.serverName, provider: draft.provider ?? "emby" }]
      : [])
  ).filter(server => server.id);
  const media: InstallationCheck[] = servers.map((server, index) => {
    const provider = mediaProviderName(server.provider);
    const supportLabel = `${provider} connection ${index + 1}`;
    return {
      kind: "media",
      id: `media:${server.id}`,
      serverId: server.id,
      label: server.name ? `${server.name} (${provider})` : supportLabel,
      supportLabel,
      description: "Verifies that HearAlong can reach this server using its saved connection. Does not test playback.",
      section: "emby",
      guide: troubleshooting + "#media-server-connection-test-fails",
    };
  });
  const plugins: InstallationCheck[] = status.account?.owner
    ? pluginCapabilities.map(capability => {
        const preparation = capability === "preparation";
        return {
          kind: "plugin",
          id: capability,
          capability,
          label: preparation ? "Companion Preparation" : "Arr Automation",
          description: preparation
            ? "Checks the worker, folder mappings and prepared audio storage. Does not process audio."
            : "Checks the Arr controller’s heartbeat and compatibility. Does not test Sonarr or Radarr connections or start searches.",
          section: "plugins",
        };
      })
    : [
        {
          kind: "unavailable",
          id: "plugins",
          label: "Optional plugins",
          description: "Only the HearAlong owner can check plugin status.",
        },
      ];
  return [
    {
      kind: "app",
      id: "app",
      label: "HearAlong and audio decoder",
      description: "Checks that the app responds and can reach its decoder. Does not play audio.",
      guide: troubleshooting + "#the-app-is-unhealthy",
    },
    ...(media.length
      ? media
      : [
          {
            kind: "unavailable" as const,
            id: "media",
            label: "Media servers",
            description: "No media server is configured. Add one to test the connection.",
            section: "emby" as const,
          },
        ]),
    ...plugins,
  ];
}

function deadline<T>(parent: AbortSignal, read: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  parent.addEventListener("abort", cancel, { once: true });
  if (parent.aborted) cancel();
  const timer = setTimeout(cancel, 10_000);
  return read(controller.signal).finally(() => {
    clearTimeout(timer);
    parent.removeEventListener("abort", cancel);
  });
}

async function readHealth(path: string, signal: AbortSignal) {
  return deadline(signal, async checkSignal => {
    const response = await hearAlongFetch(path, { signal: checkSignal, cache: "no-store" });
    const payload: { status?: unknown; reason?: unknown } | null = await response.json().catch(() => null);
    return { ok: response.ok, status: payload?.status, reason: payload?.reason };
  });
}

type Finding = Omit<CheckResult, "checkedAt">;

async function appAndDecoder(signal: AbortSignal): Promise<Finding> {
  const health = await readHealth("/api/health", signal).catch(() => null);
  if (health?.ok && health.status === "ok")
    return { outcome: "Passed", message: "HearAlong responded and reached its audio decoder." };
  if (health?.ok && health.status === "setup-required") {
    return {
      outcome: "Needs attention",
      message: "The decoder responded, but setup is incomplete. Finish connecting a media server.",
    };
  }
  return {
    outcome: "Needs attention",
    message:
      health?.reason === "decoder-unavailable"
        ? "HearAlong responded, but the decoder did not. Check that the decoder is running and both containers mount the shared decoder socket."
        : "The health check did not respond as expected. Check the HearAlong container and the address or proxy used to reach it.",
  };
}

async function mediaServer(serverId: string, signal: AbortSignal): Promise<Finding> {
  const health = await readHealth(`/api/media-server/health?server=${encodeURIComponent(serverId)}`, signal).catch(
    () => null,
  );
  return health?.ok && health.status === "ok"
    ? { outcome: "Passed", message: "The saved provider access check passed." }
    : {
        outcome: "Needs attention",
        message:
          "Could not verify saved provider access. Open Media servers to test the server address, credentials, and profile.",
      };
}

function pluginResult(settings: PluginSettings | null, capability: PluginCapability): Finding {
  if (!settings?.policyAvailable)
    return {
      outcome: "Needs attention",
      message:
        "Could not read plugin status or policy. Open Plugins and check the shared policy mount if the warning persists.",
    };
  const plugin = settings.plugins.find(item => item.capability === capability);
  if (!plugin?.enabled || (!settings.managed && plugin.connection === "missing")) {
    return {
      outcome: "Not checked",
      message: "This optional plugin is not enabled or connected. No action is needed unless you want to use it.",
    };
  }
  if (plugin.connection === "ready")
    return { outcome: "Passed", message: "The plugin reported a current, compatible heartbeat." };
  return {
    outcome: "Needs attention",
    message:
      plugin.connection === "incompatible"
        ? "The plugin does not match this installation. Check its version and shared policy mount in Compose, then refresh Plugins."
        : "No current heartbeat from this enabled plugin. Check that the service is running and has the configured shared mounts, then refresh Plugins.",
  };
}

function gib(bytes: number) {
  return (bytes / 1024 ** 3).toLocaleString(undefined, { maximumFractionDigits: 2 }) + " GiB";
}

async function preparationCheck(signal: AbortSignal): Promise<Finding> {
  const status = await deadline(signal, child => setupApi.audioPreparationStatus(0, child)).catch(() => null);
  if (!status)
    return {
      outcome: "Needs attention",
      message:
        "The worker responded but its preparation status could not be read. Check the shared preparation state mount.",
    };
  const { storage, mappingError } = status;
  const finding: Finding = {
    outcome:
      storage?.blocked || mappingError || !status.available || status.heartbeat === "stale"
        ? "Needs attention"
        : "Passed",
    message: mappingError ?? status.message,
  };
  if (storage)
    finding.detail = `Prepared audio: ${gib(storage.usedBytes)} of ${gib(storage.limitBytes)} used. Disk: ${gib(storage.freeBytes)} free; keep ${gib(storage.reserveBytes)} free.`;
  return finding;
}

export async function runInstallationChecks(checks: readonly InstallationCheck[], signal: AbortSignal) {
  const results = new Map<string, CheckResult>();
  const record = (check: InstallationCheck, finding: Finding) => {
    if (!signal.aborted) results.set(check.id, { ...finding, checkedAt: new Date() });
  };
  const servers = async () => {
    // Don't fan out unbounded requests when an installation has many servers.
    for (const check of checks) {
      if (signal.aborted) break;
      if (check.kind === "media") record(check, await mediaServer(check.serverId, signal));
    }
  };
  const plugins = async () => {
    const requested = checks.filter(check => check.kind === "plugin");
    if (signal.aborted || !requested.length) return;
    const settings = await deadline(signal, setupApi.plugins).catch(() => null);
    for (const check of requested) {
      const result = pluginResult(settings, check.capability);
      record(
        check,
        check.capability === "preparation" && result.outcome === "Passed" ? await preparationCheck(signal) : result,
      );
    }
  };
  const app = checks.find(check => check.kind === "app");
  await Promise.all([
    app && !signal.aborted ? appAndDecoder(signal).then(finding => record(app, finding)) : undefined,
    servers(),
    plugins(),
  ]);
  return results;
}

export function diagnosticCompletion(target: InstallationCheck | "all", results: ReadonlyMap<string, CheckResult>) {
  if (target !== "all") {
    const result = results.get(target.id);
    return result ? `${target.label}: ${result.outcome}. ${result.message}` : "Check could not finish.";
  }
  const counts = { Passed: 0, "Needs attention": 0, "Not checked": 0 };
  for (const { outcome } of results.values()) counts[outcome]++;
  return `Checks complete. ${counts.Passed} passed, ${counts["Needs attention"]} need attention, ${counts["Not checked"]} skipped.`;
}

export function supportSummary(
  checks: readonly InstallationCheck[],
  results: ReadonlyMap<string, CheckResult>,
  version: string,
) {
  const lines = checks.flatMap(check => {
    const result = results.get(check.id);
    return result
      ? [
          `${check.supportLabel ?? check.label}: ${result.outcome}. ${result.message} (Checked: ${result.checkedAt.toISOString()})`,
        ]
      : [];
  });
  return lines.length ? [`HearAlong ${version} diagnostics`, "", ...lines].join("\n") : "";
}
