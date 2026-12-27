import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, opendir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { WorkLimit } from "../work-limit.js";
import { preparationControlRoot } from "../preparation-config.js";

const maxQueue = 256;
const maxDirectoryEntries = 1024;
const maxRequestBytes = 512;
const issuePattern = /^[a-f0-9]{64}$/;
export const retryRevisionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const legacyName = /^\d+-[a-f0-9-]{36}\.json$/;
const retryName = /^retry-([a-f0-9]{64})\.json$/;
const enqueue = new WorkLimit(1, 1);
// Keep a UTF-8 BOM in the decoded text so JSON.parse rejects it.
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export async function readRegularJson<T>(filename: string, limit: number): Promise<T> {
  if (!(await lstat(filename)).isFile()) throw new Error("Monitor file is not a regular file.");
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const original = await handle.stat();
    if (!original.isFile() || original.size > limit)
      throw new Error("Monitor file is not regular or exceeds its size limit.");
    const buffer = Buffer.allocUnsafe(original.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== original.size) throw new Error("Monitor file changed while being read.");
    return JSON.parse(strictUtf8.decode(buffer.subarray(0, offset))) as T;
  } finally {
    await handle.close();
  }
}

async function inspectQueue(directory: string) {
  const ids = new Set<string>();
  const revisions = new Map<string, string>();
  let entries = 0;
  let jobs = 0;
  const handle = await lstat(directory)
    .then(info => {
      if (!info.isDirectory()) throw new Error("The worker control path must be a directory.");
      return opendir(directory);
    })
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  if (handle)
    for await (const entry of handle) {
      if (++entries > maxDirectoryEntries || jobs >= maxQueue) return { ids, revisions, full: true };
      if (!entry.isFile() || !(retryName.test(entry.name) || legacyName.test(entry.name))) continue;
      jobs++;
      try {
        const job = await readRegularJson<Record<string, unknown>>(path.join(directory, entry.name), maxRequestBytes);
        if (
          job.action !== "retry" ||
          ("version" in job && job.version !== 1) ||
          typeof job.issueId !== "string" ||
          !issuePattern.test(job.issueId) ||
          ("revision" in job && (typeof job.revision !== "string" || !retryRevisionPattern.test(job.revision))) ||
          (!legacyName.test(entry.name) && entry.name !== `retry-${job.issueId}.json`)
        )
          continue;
        ids.add(job.issueId);
        if (typeof job.revision === "string") revisions.set(job.issueId, job.revision);
      } catch {
        /* Missing, malformed or oversized queue items do not represent a pending retry. */
      }
    }
  return { ids, revisions, full: jobs >= maxQueue };
}

export async function pendingIssueIds(): Promise<Set<string>> {
  return (await inspectQueue(preparationControlRoot())).ids;
}

export async function queueAudioPreparationRetry(id: string, guard = () => {}): Promise<string> {
  if (!issuePattern.test(id)) throw new Error("This audio-preparation item is not valid.");
  return enqueue.run("retry", async () => {
    const directory = preparationControlRoot();
    await mkdir(directory, { recursive: true });
    const pending = await inspectQueue(directory);
    if (pending.ids.has(id)) {
      guard();
      const revision = pending.revisions.get(id);
      if (revision) return revision;
      throw new Error("An earlier retry is still queued. Wait for the worker to process it.");
    }
    if (pending.full)
      throw new Error("The preparation retry queue is full. Let the worker process it before retrying.");
    const filename = path.join(directory, `retry-${id}.json`);
    const staging = path.join(directory, `.retry-${randomUUID()}.partial`);
    try {
      const revision = randomUUID();
      await writeFile(
        staging,
        JSON.stringify({ version: 1, action: "retry", issueId: id, revision, requestedAt: new Date().toISOString() }),
        { flag: "wx", mode: 0o644 },
      );
      guard();
      await link(staging, filename).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
        throw new Error("An unexpected retry entry already exists; no file was overwritten.");
      });
      return revision;
    } finally {
      await rm(staging, { force: true });
    }
  });
}
