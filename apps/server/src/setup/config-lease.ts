import path from "node:path";
import { openPrivateDatabase } from "../private-database.js";

export const configLeaseFilename = ".hearalong-runtime.sqlite";
export const configLeaseFiles = new Set([
  configLeaseFilename,
  ...["-journal", "-wal", "-shm"].map(suffix => configLeaseFilename + suffix),
]);

/** A file lock held until this app or offline operation closes (including on a crash). */
export function acquireConfigLease(root: string): () => void {
  const lease = openPrivateDatabase(path.join(root, configLeaseFilename));
  try {
    lease.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
  } catch (cause) {
    lease.close();
    throw new Error("The configuration volume is in use. Stop the HearAlong app before running offline recovery.", {
      cause,
    });
  }
  let closed = false;
  return () => {
    if (!closed) {
      closed = true;
      lease.close();
    }
  };
}
