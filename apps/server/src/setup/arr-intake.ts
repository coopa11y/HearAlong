import { lstat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readRegularJson } from "./preparation-control.js";
import { atomicWrite } from "./state-files.js";

const ttl = 120_000;
const heartbeatTtl = 25_000;
export const validRevision = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f-]{36}$/.test(value);
export class ArrConnectionConflict extends Error {}
let writes = Promise.resolve();

// Only the web service publishes pending.json. Serialize its publish/discard
// decisions; the controller competes for the same file with an atomic rename.
export function withArrIntake<T>(action: () => Promise<T>): Promise<T> {
  const result = writes.then(action);
  writes = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export async function controllerPulse(state: string) {
  const pulse = await readRegularJson<{ version?: number; timestamp?: number; connectionTest?: boolean }>(
    join(dirname(state), "arr-settings-heartbeat.json"),
    4096,
  ).catch(() => null);
  return pulse?.version === 1 &&
    typeof pulse.timestamp === "number" &&
    Math.abs(Date.now() - pulse.timestamp) <= heartbeatTtl
    ? pulse
    : null;
}

export async function controllerReady(state: string): Promise<boolean> {
  return Boolean(await controllerPulse(state));
}

export const arrTestDeadline = 45_000;

export async function recordDiscard(root: string, revision: unknown, result: "expired" | "cancelled"): Promise<void> {
  if (validRevision(revision)) await atomicWrite(join(root, "discarded.json"), { revision, result });
}

export async function expireArrIntake(root: string): Promise<void> {
  for (const name of ["pending.json", "handoff.json", "test.json", "test-handoff.json"]) {
    const test = name.startsWith("test");
    const file = join(root, name);
    const stat = await lstat(file).catch(() => null);
    if (!stat?.isFile() || Date.now() - stat.mtimeMs < (test ? arrTestDeadline : ttl)) continue;
    const pending = test ? null : await readRegularJson<{ revision?: unknown }>(file, 16384).catch(() => null);
    const removed = await unlink(file).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return false;
      },
    );
    if (removed && !test) await recordDiscard(root, pending?.revision, "expired");
  }
}

export function sweepArrIntake(): Promise<void> {
  const root = process.env.HEARALONG_ARR_SETTINGS_DIR;
  return root ? withArrIntake(() => expireArrIntake(root)) : Promise.resolve();
}

export function cancelArrConnection(revision: string, guard: () => void): Promise<void> {
  return withArrIntake(async () => {
    const root = process.env.HEARALONG_ARR_SETTINGS_DIR;
    if (!root || !validRevision(revision)) throw new ArrConnectionConflict("Invalid Arr submission revision.");
    const file = join(root, "pending.json");
    const pending = await readRegularJson<{ revision?: unknown }>(file, 16_384).catch(() => null);
    if (pending?.revision !== revision)
      throw new ArrConnectionConflict("This submission has already been claimed or cleared.");
    guard();
    await unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") throw new ArrConnectionConflict("The controller already claimed this submission.");
      throw error;
    });
    await recordDiscard(root, revision, "cancelled");
  });
}
