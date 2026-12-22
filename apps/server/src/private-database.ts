import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

function makePrivate(filename: string, create: boolean): void {
  let file: number;
  try {
    const info = lstatSync(filename, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.nlink !== 1))
      throw new Error("Database storage must be a regular, unlinked file.");
    file = openSync(filename, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0) | (create ? constants.O_CREAT : 0), 0o600);
  } catch (error) {
    if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const info = fstatSync(file);
    if (!info.isFile() || info.nlink !== 1) throw new Error("Database storage must be a regular, unlinked file.");
    if (process.getuid && info.uid !== process.getuid())
      throw new Error("The application must own its database files.");
    fchmodSync(file, 0o600);
  } finally {
    closeSync(file);
  }
}

export function openPrivateDatabase(filename: string): DatabaseSync {
  if (filename !== ":memory:") {
    const directory = lstatSync(path.dirname(path.resolve(filename)));
    if (
      !directory.isDirectory() ||
      (process.getuid && (directory.uid !== process.getuid() || directory.mode & 0o022))
    ) {
      throw new Error(
        "Database storage must be in an application-owned directory that is not writable by other accounts.",
      );
    }
    makePrivate(filename, true);
    for (const suffix of ["-wal", "-shm", "-journal"]) makePrivate(filename + suffix, false);
  }
  return new DatabaseSync(filename);
}
