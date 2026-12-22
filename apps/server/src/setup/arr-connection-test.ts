import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { arrConnectionTestStatuses, type ArrConnectionTestResult, type ArrRole } from "@hearalong/shared";
import { readRegularJson } from "./preparation-control.js";
import { parseArrPair } from "./arr-connections.js";
import {
  ArrConnectionConflict,
  arrTestDeadline,
  controllerPulse,
  expireArrIntake,
  withArrIntake,
} from "./arr-intake.js";
import { atomicText, exists } from "./state-files.js";

let running = false;
export class ArrTestTimeout extends Error {}

export async function testArrConnections(input: unknown, guard: () => void): Promise<ArrConnectionTestResult> {
  const { kind, roles: rows } = (input ?? {}) as { kind?: unknown; roles?: unknown };
  const roles = parseArrPair(kind, rows, false);
  const requestedRoles = Object.keys(roles) as ArrRole[];
  const root = process.env.HEARALONG_ARR_SETTINGS_DIR;
  const state = process.env.HEARALONG_ARR_STATE_PATH;
  if (!root || !state) throw new ArrConnectionConflict("The Arr controller is unavailable.");
  if (running) throw new ArrConnectionConflict("An Arr connection test is already in progress.");
  running = true;
  const revision = randomUUID();
  const file = join(root, "test.json");
  const resultFile = join(dirname(state), "arr-test-result.json");
  let published = false;
  try {
    await withArrIntake(async () => {
      const pulse = await controllerPulse(state);
      if (!pulse) throw new ArrConnectionConflict("The Arr controller is offline.");
      if (pulse.connectionTest !== true)
        throw new ArrConnectionConflict("This Arr controller does not support connection testing.");
      await expireArrIntake(root);
      if (await exists(join(root, "test-handoff.json")))
        throw new ArrConnectionConflict("An Arr connection test is already in progress.");
      try {
        await atomicText(file, JSON.stringify({ version: 1, revision, kind, roles }), 0o600, guard, true);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
          throw new ArrConnectionConflict("An Arr connection test is already in progress.");
        throw error;
      }
      published = true;
    });
    const deadline = performance.now() + arrTestDeadline;
    while (performance.now() < deadline) {
      const result = await readRegularJson<{ revision: string; statuses: Record<string, unknown> }>(
        resultFile,
        4096,
      ).catch(() => null);
      if (result?.revision === revision) {
        guard();
        return {
          results: requestedRoles.map(role => {
            const status = arrConnectionTestStatuses.find(value => value === result.statuses?.[role]) ?? "unavailable";
            return { role, status };
          }),
        };
      }
      await delay(250);
    }
    throw new ArrTestTimeout("The Arr controller did not return a test result in time. No settings were saved.");
  } finally {
    try {
      // If the controller did not claim this test, discard its transient input.
      if (published)
        await withArrIntake(async () => {
          const queued = await readRegularJson<{ revision: string }>(file, 16384).catch(() => null);
          if (queued?.revision === revision) await unlink(file).catch(() => undefined);
        });
    } finally {
      running = false;
    }
  }
}
