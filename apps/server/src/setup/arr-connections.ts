import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  ArrConnectionEdit,
  ArrConnectionEdits,
  ArrConnectionInfo,
  ArrConnectionSettings,
  ArrConnectionUpdate,
} from "@hearalong/shared";
import { readRegularJson } from "./preparation-control.js";
import { atomicText, exists } from "./state-files.js";
import { pluginActionError } from "./plugin-policy.js";
import {
  ArrConnectionConflict,
  controllerPulse,
  controllerReady,
  expireArrIntake,
  validRevision,
  withArrIntake,
} from "./arr-intake.js";
export { ArrConnectionConflict } from "./arr-intake.js";

const roles = new Set(["primary_radarr", "ad_radarr", "primary_sonarr", "ad_sonarr"]);

function validEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      /^https?:\/\/[^/]+(?:\/[A-Za-z0-9_-]+)*\/?$/.test(value) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !/[\\\s]/.test(value)
    );
  } catch {
    return false;
  }
}

export function parseArrConnectionEdits(input: unknown): ArrConnectionEdits {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(role => !roles.has(role)) ||
    ["radarr", "sonarr"].some(kind => Object.hasOwn(input, `primary_${kind}`) !== Object.hasOwn(input, `ad_${kind}`))
  ) {
    throw new Error("Provide both connections for each enabled integration.");
  }
  const rows = Object.entries(input as Record<string, Partial<ArrConnectionEdit>>).map(([role, row]) => {
    if (
      !row ||
      typeof row !== "object" ||
      Object.keys(row).length !== 3 ||
      typeof row.endpoint !== "string" ||
      row.endpoint.length > 512 ||
      !validEndpoint(row.endpoint) ||
      typeof row.libraryRoot !== "string" ||
      row.libraryRoot.length > 512 ||
      !row.libraryRoot.startsWith("/") ||
      row.libraryRoot === "/" ||
      [...row.libraryRoot].some(character => character === "\\" || character.charCodeAt(0) < 32) ||
      row.libraryRoot
        .split("/")
        .slice(1)
        .some(part => !part || part === ".." || part === ".") ||
      typeof row.key !== "string" ||
      (row.key !== "" && !/^[A-Za-z0-9]{16,128}$/.test(row.key))
    ) {
      throw new Error("Check each Arr URL, library root and API key.");
    }
    return [role, { endpoint: row.endpoint, libraryRoot: row.libraryRoot, key: row.key }];
  });
  return Object.fromEntries(rows) as ArrConnectionEdits;
}

export function parseArrPair(kind: unknown, input: unknown, allowEmpty: boolean): ArrConnectionEdits {
  if (kind !== "radarr" && kind !== "sonarr") throw new Error("Choose one Arr integration.");
  const pair = parseArrConnectionEdits(input);
  if ((!allowEmpty && Object.keys(pair).length === 0) || Object.keys(pair).some(role => !role.endsWith(`_${kind}`))) {
    throw new Error("Provide one complete Arr pair.");
  }
  return pair;
}

export function queueArrConnections(input: unknown, guard: () => void): Promise<string> {
  return withArrIntake(() => publishArrConnections(input, guard));
}

async function publishArrConnections(input: unknown, guard: () => void): Promise<string> {
  const root = process.env.HEARALONG_ARR_SETTINGS_DIR;
  const state = process.env.HEARALONG_ARR_STATE_PATH;
  if (!root || !state || !(await controllerReady(state)))
    throw new ArrConnectionConflict("The Arr controller is offline. No keys were saved.");
  await expireArrIntake(root);
  const { kind, roles: rawRoles, expectedRevision, resetInventory } = (input ?? {}) as Partial<ArrConnectionUpdate>;
  if ((kind !== "radarr" && kind !== "sonarr") || (expectedRevision !== null && !validRevision(expectedRevision)))
    throw new Error("Choose one integration and provide its current revision.");
  const roles = parseArrPair(kind, rawRoles, true);
  if (
    (await pendingArrEdit(root)) ||
    (await exists(join(root, "pending.json"))) ||
    (await exists(join(root, "handoff.json")))
  ) {
    throw new ArrConnectionConflict(
      "Arr verification is already in progress. Refresh connection status before saving.",
    );
  }
  const last = await lastArrResult();
  if (expectedRevision !== (last?.revision ?? null)) {
    throw new ArrConnectionConflict(
      "Arr settings changed in another tab. Close this editor and refresh connection status before saving.",
    );
  }
  if (
    resetInventory !== undefined &&
    (resetInventory !== true || last?.inventoryConflict !== kind || !Object.keys(roles).length)
  ) {
    throw new ArrConnectionConflict("Refresh connection status and review the affected inventory before replacing it.");
  }
  const revision = randomUUID();
  try {
    const request = { version: 2, revision, kind, roles, expectedRevision, resetInventory };
    await atomicText(join(root, "pending.json"), JSON.stringify(request), 0o600, guard, true);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new ArrConnectionConflict(
        "Arr verification is already in progress. Refresh connection status before saving.",
      );
    throw error;
  }
  return revision;
}

async function lastArrResult(): Promise<ArrConnectionSettings["lastResult"]> {
  const state = process.env.HEARALONG_ARR_STATE_PATH;
  const result =
    state &&
    (await readRegularJson<ArrConnectionSettings["lastResult"]>(
      join(dirname(state), "arr-settings-result.json"),
      4096,
    ).catch(() => null));
  if (!result || !validRevision(result.revision) || (result.result !== "applied" && result.result !== "rejected"))
    return null;
  const { revision, result: status, inventoryConflict } = result;
  return status === "rejected" && (inventoryConflict === "radarr" || inventoryConflict === "sonarr")
    ? { revision, result: status, inventoryConflict }
    : { revision, result: status };
}

async function pendingArrEdit(
  root: string | undefined,
): Promise<{ revision: string; stage: "staged" | "claimed" } | null> {
  if (!root) return null;
  const state = process.env.HEARALONG_ARR_STATE_PATH;
  for (const name of ["pending.json", "handoff.json"]) {
    const pending = await readRegularJson<{ revision?: unknown }>(join(root, name), 16384).catch(() => null);
    if (validRevision(pending?.revision))
      return { revision: pending.revision, stage: name === "pending.json" ? "staged" : "claimed" };
  }
  const claimed =
    state &&
    (await readRegularJson<{ revision?: unknown }>(join(dirname(state), "arr-settings-pending.json"), 4096).catch(
      () => null,
    ));
  if (!claimed || !validRevision(claimed.revision)) return null;
  return claimed.revision === (await lastArrResult())?.revision
    ? null
    : { revision: claimed.revision, stage: "claimed" };
}

export async function arrConnectionSettings(): Promise<ArrConnectionSettings> {
  const root = process.env.HEARALONG_ARR_SETTINGS_DIR;
  const state = process.env.HEARALONG_ARR_STATE_PATH;
  const discarded =
    root &&
    (await readRegularJson<ArrConnectionSettings["lastDiscarded"]>(join(root, "discarded.json"), 4096).catch(
      () => null,
    ));
  const pending = await pendingArrEdit(root);
  const lastResult = await lastArrResult();
  const pulse = root && state && !(await pluginActionError("arr")) ? await controllerPulse(state) : null;
  return {
    editable: Boolean(pulse),
    canTest: pulse?.connectionTest === true,
    connections: await arrConnections(),
    lastResult,
    pendingRevision: pending?.revision !== lastResult?.revision ? (pending?.revision ?? null) : null,
    ...(pending && pending.revision !== lastResult?.revision ? { pendingStage: pending.stage } : {}),
    ...(discarded && validRevision(discarded.revision) && ["expired", "cancelled"].includes(discarded.result)
      ? { lastDiscarded: { revision: discarded.revision, result: discarded.result } }
      : {}),
  };
}

export async function arrConnections(): Promise<ArrConnectionInfo[]> {
  const statePath = process.env.HEARALONG_ARR_STATE_PATH;
  if (!statePath) return [];
  try {
    const value = await readRegularJson<{ version?: number; connections?: ArrConnectionInfo[] }>(
      join(dirname(statePath), "arr-connections.json"),
      8192,
    );
    if (value.version !== 1 || !Array.isArray(value.connections) || value.connections.length > 4) return [];
    if (new Set(value.connections.map(row => row?.role)).size !== value.connections.length) return [];
    return value.connections.flatMap(row => {
      if (
        !row ||
        !roles.has(row.role) ||
        typeof row.endpoint !== "string" ||
        typeof row.libraryRoot !== "string" ||
        !row.libraryRoot.startsWith("/")
      )
        return [];
      const url = new URL(row.endpoint);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        return [];
      return [{ role: row.role, endpoint: row.endpoint, libraryRoot: row.libraryRoot }];
    });
  } catch {
    return [];
  }
}
