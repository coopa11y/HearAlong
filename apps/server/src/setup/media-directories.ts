import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";

export async function readableDirectory(value: string): Promise<boolean> {
  try {
    const details = await stat(value);
    await access(value, constants.R_OK);
    return details.isDirectory();
  } catch {
    return false;
  }
}
