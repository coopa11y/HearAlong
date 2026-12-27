import path from "node:path";
import { randomUUID } from "node:crypto";
import { access, link, mkdir, open, rename, rm } from "node:fs/promises";

export class PublicationSyncError extends Error {}

export async function syncDirectory(root: string): Promise<void> {
  if (process.platform === "win32") return;
  const directory = await open(root, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export async function exists(filename: string): Promise<boolean> {
  try {
    await access(filename);
    return true;
  } catch {
    return false;
  }
}

export async function atomicWrite(filename: string, value: unknown, mode = 0o600, guard = () => {}): Promise<void> {
  await atomicText(filename, `${JSON.stringify(value, null, 2)}\n`, mode, guard);
}

export async function atomicText(
  filename: string,
  value: string,
  mode = 0o600,
  guard = () => {},
  exclusive = false,
): Promise<void> {
  await mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
  const temporary = `${filename}.${randomUUID()}.partial`;
  try {
    const handle = await open(temporary, "wx", mode);
    try {
      await handle.writeFile(value);
      await handle.sync();
    } finally {
      await handle.close();
    }
    guard();
    if (exclusive) await link(temporary, filename);
    else await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
  // The file is already visible. Persist the rename or link (and temporary
  // name removal) before acknowledging it, without attempting a rollback.
  try {
    await syncDirectory(path.dirname(filename));
  } catch (cause) {
    throw new PublicationSyncError(
      "The file was published but its durability is uncertain. Check storage and restart before editing again.",
      { cause },
    );
  }
}
