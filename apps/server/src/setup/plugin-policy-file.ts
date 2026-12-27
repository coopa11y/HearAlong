import { randomUUID } from "node:crypto";
import type { PluginCapability } from "@hearalong/shared";
import pluginPolicySchema from "@hearalong/shared/plugin-policy.schema.json" with { type: "json" };
import { Ajv } from "ajv";
import { readRegularJson } from "./preparation-control.js";
import { atomicText } from "./state-files.js";

type Decisions = Record<PluginCapability, boolean>;
export type PluginPolicy = { version: 1; installationId: string; enabled: Decisions };
export const disabledPlugins: Decisions = { preparation: false, arr: false };
export const pluginJsonLimit = 4096;
export const pluginPolicyPath = () => process.env.HEARALONG_PLUGIN_POLICY_PATH;
const validatePolicy = new Ajv({ strict: true, ownProperties: true }).compile<PluginPolicy>(pluginPolicySchema);

async function inspectPolicy(filename: string) {
  try {
    const data = await readRegularJson<unknown>(filename, pluginJsonLimit);
    if (validatePolicy(data))
      return {
        kind: "valid",
        policy: {
          version: 1,
          installationId: data.installationId,
          enabled: { preparation: data.enabled.preparation, arr: data.enabled.arr },
        },
      } as const;
    // Only the app may initialize old files without a binding. Workers still
    // deny them, and explicitly invalid bindings must never be repaired here.
    if (data && typeof data === "object" && !Array.isArray(data) && !Object.hasOwn(data, "installationId")) {
      const legacy = { ...data, installationId: "0".repeat(32) };
      if (validatePolicy(legacy))
        return {
          kind: "legacy",
          enabled: {
            preparation: legacy.enabled.preparation,
            arr: legacy.enabled.arr,
          },
        } as const;
    }
    return { kind: "invalid" } as const;
  } catch (error) {
    return { kind: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "invalid" } as const;
  }
}

export async function readPluginPolicy(filename: string): Promise<PluginPolicy | null> {
  const inspected = await inspectPolicy(filename);
  return inspected.kind === "valid" ? inspected.policy : null;
}

export async function initializePluginPolicy(): Promise<void> {
  const filename = pluginPolicyPath();
  if (!filename) return;
  const inspected = await inspectPolicy(filename);
  if (inspected.kind === "valid") return;
  if (inspected.kind === "invalid") throw new Error("Plugin policy is invalid or unreadable.");
  const policy: PluginPolicy = {
    version: 1,
    installationId: randomUUID().replaceAll("-", ""),
    enabled: inspected.kind === "legacy" ? inspected.enabled : disabledPlugins,
  };
  try {
    await atomicText(filename, `${JSON.stringify(policy, null, 2)}\n`, 0o640, undefined, inspected.kind === "missing");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !(await readPluginPolicy(filename))) throw error;
  }
}
