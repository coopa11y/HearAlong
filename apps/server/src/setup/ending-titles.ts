import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MediaPathMapping } from "@hearalong/shared";
import { config } from "../config.js";
import { preparationStateFile } from "../preparation-config.js";
import { preparationPolicy } from "../preparation-roots.js";
import { canonicalMediaPath, loadAlignedAudioReceipt } from "../receipts.js";
import { issueId } from "./preparation-status.js";

const pageSize = 25;
type Data = Record<string, unknown>;
export type TitleQuery = { filter: string; offset: number };

export function validTitleQuery(input: unknown): input is TitleQuery {
  if (!input || typeof input !== "object") return false;
  const { filter, offset } = input as Data;
  return (
    typeof filter === "string" &&
    filter.length <= 100 &&
    typeof offset === "number" &&
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    offset % pageSize === 0
  );
}

function validSource(source: unknown): source is string {
  return (
    typeof source === "string" &&
    source.length <= 4096 &&
    path.posix.isAbsolute(source) &&
    !source.includes("\\") &&
    !source.includes("\0") &&
    path.posix.normalize(source) === source
  );
}

function lookupKeys(value: unknown) {
  return value && typeof value === "object" ? Object.keys(value).filter(validSource) : [];
}

function extraSources(state: Data, rules: Data) {
  // Keep old workers readable, but never mix their disposable signatures into a new snapshot.
  const legacy = state.endingTitles === undefined ? lookupKeys(state.readySignatures) : [];
  return [...new Set([...lookupKeys(rules), ...lookupKeys(state.records), ...legacy])];
}

async function snapshot(state: Data): Promise<DatabaseSync | null> {
  const index = state.endingTitles;
  if (!index || typeof index !== "object" || !("revision" in index) || typeof index.revision !== "string") return null;
  const filename = path.join(path.dirname(preparationStateFile()), "ending-titles.sqlite");
  let db: DatabaseSync | undefined;
  try {
    if (!(await lstat(filename)).isFile()) return null;
    db = new DatabaseSync(filename, { readOnly: true, timeout: 250 });
    db.exec("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
    if (db.prepare("SELECT revision FROM snapshot LIMIT 1").get()?.revision === index.revision) return db;
  } catch {
    // An interrupted rebuild must not hide saved rules or prevent their removal.
  }
  db?.close();
  return null;
}

const normalize = (name: string) =>
  name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function page(db: DatabaseSync | null, extras: string[], query: TitleQuery) {
  const filter = normalize(query.filter);
  const candidates = extras.map(source => [issueId(source), source, normalize(path.posix.parse(source).name)]);
  if (!db) {
    return candidates
      .filter(row => row[2]!.includes(filter))
      .sort((a, b) => a[2]!.localeCompare(b[2]!) || a[0]!.localeCompare(b[0]!))
      .slice(query.offset, query.offset + pageSize + 1)
      .map(row => row[1]!);
  }
  // SQLite merges the indexed ready rows with the much smaller set of reviews
  // and saved overrides. Only one page and a lookahead cross into JavaScript.
  const rows = db
    .prepare(
      `
    SELECT id, source, term FROM titles WHERE instr(term, ?) > 0
    UNION ALL
    SELECT value->>0, value->>1, value->>2 FROM json_each(?)
    WHERE instr(value->>2, ?) > 0 AND NOT EXISTS (SELECT 1 FROM titles WHERE id=value->>0)
    ORDER BY 3, 1 LIMIT ? OFFSET ?`,
    )
    .all(filter, JSON.stringify(candidates), filter, pageSize + 1, query.offset);
  return rows.map(({ id, source }) => {
    if (!validSource(source) || issueId(source) !== id) throw new Error("Invalid ending title.");
    return source;
  });
}

export async function titlePage(state: Data, rules: Data, query: TitleQuery) {
  const db = await snapshot(state);
  const extras = extraSources(state, rules);
  const legacyGap =
    state.endingTitles === undefined &&
    typeof state.readyCount === "number" &&
    state.readyCount > lookupKeys(state.readySignatures).length;
  let indexUnavailable = !db && (state.endingTitles !== undefined || legacyGap);
  let rows: string[];
  try {
    rows = page(db, extras, query);
  } catch {
    indexUnavailable = true;
    rows = page(null, extras, query);
  } finally {
    db?.close();
  }
  return { sources: rows.slice(0, pageSize), more: rows.length > pageSize, indexUnavailable };
}

async function verifyReady(source: string, paths: MediaPathMapping[]) {
  const policy = preparationPolicy(paths);
  if (policy.mappingError) return false;
  const roots = policy.mappings ?? paths.map(row => ({ canonicalPath: row.embyPath, normalPath: row.containerPath }));
  for (const { canonicalPath, normalPath } of roots) {
    const prefix = canonicalPath.replace(/\/?$/, "/");
    if (!source.startsWith(prefix)) continue;
    const file = path.join(normalPath, source.slice(prefix.length));
    if (canonicalMediaPath(file, paths) !== source || (await realpath(file).catch(() => null)) !== file) continue;
    const result = await loadAlignedAudioReceipt(
      file,
      config.alignedAudioRoot,
      config.preparationMinimumConfidence,
      paths,
    );
    if (result.status === "ready") return true;
  }
  return false;
}

export async function endingSource(id: string, state: Data, rules: Data, paths: MediaPathMapping[]) {
  // Existing overrides remain editable even after retirement. Review rows may
  // not have playable audio yet: choosing a rule is how an owner fixes them.
  const known = extraSources(state, rules).find(source => issueId(source) === id);
  if (known) return known;
  const db = await snapshot(state);
  if (!db) return;
  let source: unknown;
  try {
    source = db.prepare("SELECT source FROM titles WHERE id=?").get(id)?.source;
  } finally {
    db.close();
  }
  // The index is for discovery only. Constrain the file to the owner's
  // current media mappings and recheck the receipt before a new override.
  if (validSource(source) && issueId(source) === id && (await verifyReady(source, paths))) return source;
}
