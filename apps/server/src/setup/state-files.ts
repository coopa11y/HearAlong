import path from "node:path";
import { randomUUID } from "node:crypto";
import { access, link, mkdir, open, rename, rm } from "node:fs/promises";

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
}
