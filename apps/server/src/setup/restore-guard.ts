import path from "node:path";
import { lstat, open, readdir } from "node:fs/promises";
import { acquireConfigLease, configLeaseFiles } from "./config-lease.js";
import { atomicText } from "./state-files.js";

const marker = ".hearalong-restore-pending";
export const restoreMarkerPath = (root: string) => path.join(root, marker);

export async function pendingRestore(root: string) {
  try {
    return Boolean(await lstat(restoreMarkerPath(root)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function syncRestoreDirectory(root: string) {
  if (process.platform === "win32") return;
  const directory = await open(root, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export async function beginRestore(root: string) {
  const release = acquireConfigLease(root);
  try {
    if (await pendingRestore(root))
      throw new Error("Restore already pending. Keep the service stopped and complete the restore.");
    if ((await readdir(root)).some(name => !configLeaseFiles.has(name))) {
      throw new Error("Restore requires a new, empty configuration volume. Keep the old volume intact.");
    }
    await atomicText(restoreMarkerPath(root), "1\n", 0o600, undefined, true);
    await syncRestoreDirectory(root);
  } finally {
    release();
  }
}
