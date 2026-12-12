import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { preparationEngineRevisions, isPreparationTrack, type MediaPathMapping, type PreparationTrack } from "@hearalong/shared";
import { MediaBusyError, WorkLimit } from "./work-limit.js";

export interface AlignedAudioReceipt {
  version: 1;
  state: "ready";
  sourcePath: string;
  audioFile: string;
  streamTitle: string;
  preparationTrack?: PreparationTrack;
  confidence: number;
  adsyncRevision: string;
  sourceSha256: string;
  adSourceSha256: string;
  audioSha256: string;
  generatedAt: string;
  sourceSize?: string;
  sourceMtimeNs?: string;
}

export type ReceiptLookup =
  | { status: "missing" }
  | { status: "invalid"; reason: string }
  | { status: "ready"; receipt: AlignedAudioReceipt; audioPath: string };

const sha256Pattern = /^[a-f0-9]{64}$/;
export const PREPARATION_ENGINE_REVISION = preparationEngineRevisions.current;
const supportedPlaybackRevisions = new Set([PREPARATION_ENGINE_REVISION, ...preparationEngineRevisions.legacy]);
const audioChecks = new WorkLimit(3, 3);
const verifiedAudio = new Map<string, string>();
const checkingAudio = new Map<string, Promise<string>>();
const timestampSettleNs = 2_000_000_000n;

function assetIdentity(value: Awaited<ReturnType<typeof assetStat>>): string {
  return [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].join(":");
}

const assetStat = (filename: string) => stat(filename, { bigint: true });
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

async function confinedAsset(root: string, relative: string): Promise<string> {
  const candidate = path.resolve(root, relative);
  const actual = await realpath(candidate);
  const relation = path.relative(root, actual);
  if (actual !== candidate || relation === "" || relation === ".." || relation.startsWith(".." + path.sep) || path.isAbsolute(relation)) {
    throw new Error("The prepared asset is outside its library.");
  }
  return candidate;
}

async function hashAudio(filename: string): Promise<string> {
  const info = await assetStat(filename);
  if (!info.isFile() || !info.size) throw new Error("The replacement audio is not a regular nonempty file.");
  const identity = assetIdentity(info);
  // BigInt exposes nanoseconds but does not change the filesystem's precision.
  // Two same-size writes can receive identical timestamps within one tick. Do
  // not reuse (or promote) a verification made while the file is still fresh.
  const settledBefore = BigInt(Date.now()) * 1_000_000n - timestampSettleNs;
  const settled = info.ctimeNs <= settledBefore && info.mtimeNs <= settledBefore;
  const key = filename + "\0" + identity;
  const cached = settled ? verifiedAudio.get(key) : undefined;
  if (cached) return cached;
  let pending = settled ? checkingAudio.get(key) : undefined;
  if (!pending) {
    pending = audioChecks.run("prepared-audio", async () => {
      const file = await open(filename, readFlags);
      try {
        if (assetIdentity(await file.stat({ bigint: true })) !== identity) throw new Error("Replacement audio changed.");
        const digest = createHash("sha256");
        for await (const chunk of file.createReadStream({ autoClose: false })) digest.update(chunk as Buffer);
        if (assetIdentity(await file.stat({ bigint: true })) !== identity) throw new Error("Replacement audio changed.");
        const result = digest.digest("hex");
        if (settled) {
          verifiedAudio.set(key, result);
          if (verifiedAudio.size > 512) verifiedAudio.delete(verifiedAudio.keys().next().value!);
        }
        return result;
      } finally { await file.close(); }
    });
    if (settled) {
      pending = pending.finally(() => checkingAudio.delete(key));
      checkingAudio.set(key, pending);
    }
  }
  return pending;
}

function receiptMapping(mediaPath: string, mappings: MediaPathMapping[]) {
  const filename = mediaPath.replaceAll("\\", "/");
  for (const mapping of mappings.toSorted((a, b) => b.containerPath.length - a.containerPath.length)) {
    const inputRoot = `${mapping.containerPath.replaceAll("\\", "/").replace(/\/$/, "")}/`;
    const canonicalRoot = `${mapping.embyPath.replace(/\/$/, "")}/`;
    if (!filename.startsWith(inputRoot)) continue;
    const relative = filename.slice(inputRoot.length);
    const normalized = path.posix.normalize(relative);
    if (normalized === ".." || normalized.startsWith("../") || path.posix.isAbsolute(normalized)) return null;
    return { path: path.posix.join(canonicalRoot, normalized), mapping };
  }
  return null;
}

export function canonicalMediaPath(mediaPath: string, mappings: MediaPathMapping[]): string | null {
  return receiptMapping(mediaPath, mappings)?.path ?? null;
}

export function receiptPathFor(mediaPath: string, receiptRoot: string, mappings: MediaPathMapping[]): string | null {
  const entry = receiptMapping(mediaPath, mappings);
  if (!entry) return null;
  const { path: canonical, mapping } = entry;
  const canonicalRoot = `${mapping.embyPath.replace(/\/$/, "")}/`;
  const group = mapping.alignedAudioGroup?.trim() || path.posix.basename(canonicalRoot);
  if (!group || group === "." || group === ".." || group.includes("/") || group.includes("\\")) return null;
  const relative = path.posix.join(group, canonical.slice(canonicalRoot.length));
  const extension = path.posix.extname(relative);
  const receiptRelative = `${extension ? relative.slice(0, -extension.length) : relative}.hearalong.json`;
  const paths = /^[a-z]:[/\\]/i.test(receiptRoot) ? path.win32 : path.posix;
  const target = paths.resolve(receiptRoot, receiptRelative);
  const root = paths.resolve(receiptRoot).replace(/[/\\]$/, "") + paths.sep;
  return target.startsWith(root) ? target : null;
}

const validSourceStats = (receipt: Record<string, unknown>): boolean =>
  receipt.sourceSize === undefined && receipt.sourceMtimeNs === undefined
  || typeof receipt.sourceSize === "string" && /^\d+$/.test(receipt.sourceSize)
    && typeof receipt.sourceMtimeNs === "string" && /^\d+$/.test(receipt.sourceMtimeNs);

const validAssetName = (value: unknown): boolean =>
  typeof value === "string" && Boolean(value) && value !== "." && value !== ".." && !/[/\\:]/.test(value);

export function validateReceipt(
  value: unknown,
  expectedSourcePath: string,
  minimumConfidence: number,
): AlignedAudioReceipt | null {
  if (!value || typeof value !== "object" || !Number.isFinite(minimumConfidence) || minimumConfidence < 0 || minimumConfidence > 1) return null;
  const receipt = value as Record<string, unknown>;
  if (
    receipt.version !== 1
    || receipt.state !== "ready"
    || receipt.sourcePath !== expectedSourcePath
    || !validAssetName(receipt.audioFile)
    || typeof receipt.streamTitle !== "string"
    || !receipt.streamTitle.trim()
    || (receipt.preparationTrack !== undefined && !isPreparationTrack(receipt.preparationTrack))
    || typeof receipt.confidence !== "number"
    || !Number.isFinite(receipt.confidence)
    || receipt.confidence < minimumConfidence
    || receipt.confidence > 1
    || typeof receipt.adsyncRevision !== "string"
    || !supportedPlaybackRevisions.has(receipt.adsyncRevision)
    || typeof receipt.sourceSha256 !== "string"
    || !sha256Pattern.test(receipt.sourceSha256)
    || typeof receipt.adSourceSha256 !== "string"
    || !sha256Pattern.test(receipt.adSourceSha256)
    || typeof receipt.audioSha256 !== "string"
    || !sha256Pattern.test(receipt.audioSha256)
    || typeof receipt.generatedAt !== "string"
    || Number.isNaN(Date.parse(receipt.generatedAt))
    || !validSourceStats(receipt)
  ) return null;
  return receipt as unknown as AlignedAudioReceipt;
}

export async function loadAlignedAudioReceipt(
  mediaPath: string,
  receiptRoot: string,
  minimumConfidence: number,
  mappings: MediaPathMapping[],
): Promise<ReceiptLookup> {
  const sourcePath = canonicalMediaPath(mediaPath, mappings);
  const receiptPath = receiptPathFor(mediaPath, receiptRoot, mappings);
  if (!sourcePath || !receiptPath) return { status: "missing" };
  let raw: string;
  let root: string;
  let localReceipt: string;
  try {
    root = await realpath(receiptRoot);
    localReceipt = await confinedAsset(root, path.relative(receiptRoot, receiptPath));
    const file = await open(localReceipt, readFlags);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 65536) throw new Error("Invalid receipt file.");
      const buffer = Buffer.alloc(65537);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead > 65536) throw new Error("Invalid receipt file.");
      raw = buffer.toString("utf8", 0, bytesRead);
    } finally { await file.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    return { status: "invalid", reason: "The aligned-audio receipt could not be read." };
  }
  let receipt: AlignedAudioReceipt | null;
  try {
    receipt = validateReceipt(JSON.parse(raw) as unknown, sourcePath, minimumConfidence);
  } catch {
    receipt = null;
  }
  if (!receipt) return { status: "invalid", reason: "The aligned-audio receipt needs review." };
  try {
    const source = await assetStat(mediaPath);
    if (!source.isFile() || (receipt.sourceSize !== undefined
      ? String(source.size) !== receipt.sourceSize || String(source.mtimeNs) !== receipt.sourceMtimeNs
      : Number(source.mtimeMs) > Date.parse(receipt.generatedAt))) {
      return { status: "invalid", reason: "The prepared audio no longer matches the current media generation." };
    }
    const candidate = await confinedAsset(root, path.relative(root, path.join(path.dirname(localReceipt), receipt.audioFile)));
    if (await hashAudio(candidate) !== receipt.audioSha256) return { status: "invalid", reason: "The prepared audio failed its integrity check." };
    return { status: "ready", receipt, audioPath: candidate };
  } catch (error) {
    if (error instanceof MediaBusyError) throw error;
    return { status: "invalid", reason: "The prepared audio file is missing or inaccessible." };
  }
}
