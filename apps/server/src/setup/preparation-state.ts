import { preparationStateFile } from "../preparation-config.js";
import { readRegularJson } from "./preparation-control.js";

export type MonitorState = Record<string, unknown>;
export class UnsupportedWorkerState extends Error {}

function isMap(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The first checkpoints predate schemaVersion. Never reinterpret a newer checkpoint as v1. */
export async function readState(allowMissing = false): Promise<MonitorState> {
  let state: unknown;
  try {
    state = await readRegularJson(preparationStateFile(), 8 * 1024 * 1024);
  } catch (error) {
    if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  if (!isMap(state)) throw new Error("Invalid preparation state.");
  if ("schemaVersion" in state && state.schemaVersion !== 1)
    throw new UnsupportedWorkerState("Unsupported preparation status version. Run matching app and worker versions.");
  for (const key of ["readySignatures", "retryOutcomes", "records"]) {
    if (key in state && !isMap(state[key])) throw new Error("Invalid preparation state sections.");
  }
  return state;
}
