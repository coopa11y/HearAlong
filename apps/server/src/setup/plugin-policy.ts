import { dirname, join } from "node:path";
import { pluginCapabilities, type PluginCapability, type PluginSettings, type PluginStatus } from "@hearalong/shared";
import { preparationStateFile } from "../preparation-config.js";
import { WorkLimit } from "../work-limit.js";
import { readRegularJson } from "./preparation-control.js";
import { atomicWrite } from "./state-files.js";
import { disabledPlugins, pluginJsonLimit, pluginPolicyPath, readPluginPolicy } from "./plugin-policy-file.js";

const names = { preparation: "Companion Preparation", arr: "Arr Automation" } as const;
const officialIds = { preparation: "hearalong.preparation", arr: "hearalong.arr" } as const;
const writes = new WorkLimit(1, 1);
const maxAge = 25_000;
const heartbeatPath = (capability: PluginCapability) =>
  join(
    dirname(
      capability === "preparation"
        ? preparationStateFile()
        : (process.env.HEARALONG_ARR_STATE_PATH ?? "/arr-state/automation.json"),
    ),
    "plugin-heartbeat.json",
  );

export function isPluginCapability(value: unknown): value is PluginCapability {
  return pluginCapabilities.some(capability => capability === value);
}

export async function pluginApproved(capability: PluginCapability): Promise<boolean> {
  const filename = pluginPolicyPath();
  return !filename || (await readPluginPolicy(filename))?.enabled[capability] === true;
}

// Unmanaged installations may intentionally use the worker's own settings.
// A managed preparation plugin requires a destination for app-authored policy.
export function missingManagedWorkerTarget(): boolean {
  return Boolean(pluginPolicyPath() && !process.env.HEARALONG_WORKER_POLICY_FILE?.trim());
}

// undefined means Compose-managed, null means the managed policy is not readable.
async function connection(
  capability: PluginCapability,
  installationId: string | null | undefined,
): Promise<Pick<PluginStatus, "connection" | "pluginId">> {
  const pulse = await readRegularJson<{
    version?: unknown;
    capability?: unknown;
    id?: unknown;
    timestamp?: unknown;
    policyMode?: unknown;
    installationId?: unknown;
  } | null>(heartbeatPath(capability), pluginJsonLimit).then(
    value => ({ value, missing: false }),
    error => ({ value: null, missing: error?.code === "ENOENT" }),
  );
  if (pulse.missing) return { connection: "missing", pluginId: null };
  const value = pulse.value;
  if (
    value?.version !== 1 ||
    value.capability !== capability ||
    (installationId !== undefined &&
      (!installationId || value.policyMode !== "managed" || value.installationId !== installationId)) ||
    typeof value.id !== "string" ||
    !/^[a-z][a-z0-9.-]{0,63}$/.test(value.id) ||
    typeof value.timestamp !== "number" ||
    !Number.isFinite(value.timestamp)
  ) {
    return { connection: "incompatible", pluginId: null };
  }
  return { connection: Math.abs(Date.now() - value.timestamp) <= maxAge ? "ready" : "offline", pluginId: value.id };
}

export async function pluginActionError(capability: PluginCapability): Promise<string | null> {
  const filename = pluginPolicyPath();
  // A deployment on an earlier Compose file is already operated by its host owner.
  if (!filename) return null;
  const policy = await readPluginPolicy(filename);
  if (!policy) return "Plugin policy is unavailable. Check the shared policy file and restart HearAlong.";
  const pulse = await connection(capability, policy.installationId);
  if (pulse.connection !== "ready")
    return `${names[capability]} is not connected. Check the plugin service in Compose and refresh Plugins.`;
  if (!policy.enabled[capability]) return `${names[capability]} is disabled. Enable it under Admin settings, Plugins.`;
  return null;
}

export async function readPluginSettings(): Promise<PluginSettings> {
  const filename = pluginPolicyPath();
  const policy = filename ? await readPluginPolicy(filename) : null;
  const installationId = filename ? (policy?.installationId ?? null) : undefined;
  const enabled = filename ? (policy?.enabled ?? disabledPlugins) : { preparation: true, arr: true };
  // Only the app's deployment can designate release-managed services as official.
  // The heartbeat's ID is not proof of who built or supplied the plugin image.
  const official = new Set((process.env.HEARALONG_OFFICIAL_PLUGINS ?? "").split(",").map(value => value.trim()));
  return {
    managed: Boolean(filename),
    policyAvailable: !filename || policy !== null,
    plugins: await Promise.all(
      pluginCapabilities.map(async (capability): Promise<PluginStatus> => {
        const pulse = await connection(capability, installationId);
        return {
          capability,
          name: names[capability],
          enabled: enabled[capability],
          ...pulse,
          support: !pulse.pluginId
            ? null
            : official.has(capability) && pulse.pluginId === officialIds[capability]
              ? "official"
              : "community",
        };
      }),
    ),
  };
}

export class PluginConfigurationError extends Error {}

export function setPluginEnabled(capability: PluginCapability, enabled: boolean, guard: () => void): Promise<void> {
  return writes.run("plugin-policy", async () => {
    const filename = pluginPolicyPath();
    if (!filename) throw new PluginConfigurationError("This deployment manages its plugins through Compose.");
    const policy = await readPluginPolicy(filename);
    if (!policy)
      throw new PluginConfigurationError(
        "Plugin policy is unavailable. Check the shared policy file and restart HearAlong.",
      );
    if (enabled && (await connection(capability, policy.installationId)).connection !== "ready") {
      throw new PluginConfigurationError("Start a compatible plugin with Compose before enabling it.");
    }
    await atomicWrite(filename, { ...policy, enabled: { ...policy.enabled, [capability]: enabled } }, 0o640, guard);
  });
}
