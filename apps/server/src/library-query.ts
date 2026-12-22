import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { LRUCache } from "lru-cache";
import {
  ALL_BROWSE_LANGUAGES,
  languageBase,
  languageKey,
  languageLabel,
  type LibraryLanguageOption,
} from "@hearalong/shared";
import type { LibraryScope } from "./library-scope.js";
import { hasTrackMembership, installTrackMembership } from "./library-track-membership.js";
export type QueryScope = Pick<LibraryScope, "encodedIds" | "revision">;

export interface LibraryFilters {
  primaryLanguage: string;
  companion?: string;
  trackType?: "description" | "standard";
  mediaType?: string;
  search?: string;
  offset?: number;
  limit?: number;
}

const order = "COALESCE(series_name, title), season_number, episode_number, title, id";
const membership = "library_items.id IN (SELECT value FROM json_each(?))";
function languageMatch(alias: "p" | "c", requested: string, indexed: boolean) {
  const key = languageKey(requested);
  const track = `json_extract(${alias}.value, '$.language')`;
  return key.includes("-")
    ? { sql: indexed ? `${alias}.lang_key = ?` : `catalog_language_key(${track}) = ?`, value: key }
    : { sql: indexed ? `${alias}.lang_base = ?` : `catalog_language_base(${track}) = ?`, value: languageBase(key) };
}

function trackSource(side: "p" | "c", indexed: boolean) {
  return indexed
    ? `library_track_lookup ${side} WHERE ${side}.item_id=library_items.id AND ${side}.side='${side}' AND `
    : `json_each(${side === "p" ? "primary" : "companion"}_tracks) ${side} WHERE `;
}

// combinedStatus reports missing only if every matching cut is missing.
// Keep the common single-edition case on the plain status column.
function missingCondition(
  primary: ReturnType<typeof languageMatch> | null,
  indexed: boolean,
  bindings: SQLInputValue[],
) {
  if (!primary) return "companion_status = 'missing'";
  const edition = indexed ? "p.edition" : "json_extract(p.value,'$.edition')";
  bindings.push(primary.value);
  return `(companion_status = 'missing' OR (edition_statuses IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM ${trackSource("p", indexed)}${primary.sql}
      AND json_extract(edition_statuses, '$[' || ${edition} || ']') IS NOT 'missing'
  )))`;
}

function conditions(filters: LibraryFilters, indexed: boolean) {
  const clauses: string[] = [];
  const bindings: SQLInputValue[] = [];
  const primary =
    filters.primaryLanguage !== ALL_BROWSE_LANGUAGES ? languageMatch("p", filters.primaryLanguage, indexed) : null;
  if (filters.mediaType === "movie" || filters.mediaType === "series") {
    clauses.push("media_type = ?");
    bindings.push(filters.mediaType === "movie" ? "movie" : "episode");
  }
  const search = filters.search?.trim().toLocaleLowerCase();
  if (search) {
    clauses.push("instr(catalog_lower(title || ' ' || coalesce(series_name, '')), ?) > 0");
    bindings.push(search);
  }
  if (primary) bindings.push(primary.value);
  let condition = primary?.sql ?? "";
  if (filters.companion === "missing") clauses.push(missingCondition(primary, indexed, bindings));
  else {
    const match: string[] = [];
    if (filters.companion && filters.companion !== "any") {
      const companion = languageMatch("c", filters.companion, indexed);
      match.push(companion.sql);
      bindings.push(companion.value);
    }
    const kind = filters.trackType;
    if (kind) {
      match.push(indexed ? "c.described = ?" : "COALESCE(json_extract(c.value, '$.audioDescription'), 0) = ?");
      bindings.push(Number(kind === "description"));
    }
    if (match.length) {
      if (primary)
        match.push(
          indexed
            ? "c.edition=p.edition"
            : "COALESCE(json_extract(c.value,'$.edition'),0)=COALESCE(json_extract(p.value,'$.edition'),0)",
        );
      const companion = `EXISTS (SELECT 1 FROM ${trackSource("c", indexed)}${match.join(" AND ")})`;
      condition = primary ? `${condition} AND ${companion}` : companion;
    }
  }
  if (condition) clauses.push(primary ? `EXISTS (SELECT 1 FROM ${trackSource("p", indexed)}${condition})` : condition);
  return { where: clauses.join(" AND ") || "1", bindings };
}

export class LibraryQueries {
  private readonly indexed: boolean;
  private readonly facets = new Map<string, ReturnType<LibraryQueries["loadFacets"]>>();
  private readonly counts = new LRUCache<string, { movies: number; episodes: number }>({ max: 64 });

  constructor(
    private readonly database: DatabaseSync,
    readonly = false,
  ) {
    database.function("catalog_lower", { deterministic: true }, value => String(value).toLocaleLowerCase());
    database.function("catalog_language_base", { deterministic: true }, value =>
      languageBase(typeof value === "string" ? value : null),
    );
    database.function("catalog_language_key", { deterministic: true }, value =>
      languageKey(typeof value === "string" ? value : null),
    );
    if (!readonly) {
      database.exec(`CREATE INDEX IF NOT EXISTS library_sort ON library_items(${order})`);
      installTrackMembership(database);
    }
    this.indexed = hasTrackMembership(database);
  }

  invalidateFacets(): void {
    this.facets.clear();
    this.counts.clear();
  }

  page<Row>(filters: LibraryFilters, scope?: QueryScope) {
    const filtersOnly = conditions(filters, this.indexed);
    const where = scope ? `${membership} AND ${filtersOnly.where}` : filtersOnly.where;
    const bindings = scope ? [scope.encodedIds, ...filtersOnly.bindings] : filtersOnly.bindings;
    const offset = Number.isSafeInteger(filters.offset) ? Math.max(0, filters.offset!) : 0;
    const limit = Number.isSafeInteger(filters.limit) ? Math.min(250, Math.max(1, filters.limit!)) : 100;
    const rows = this.database
      .prepare(`SELECT * FROM library_items WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...bindings, limit, offset) as unknown as Row[];
    const mediaTypeCounts = this.count(where, bindings, JSON.stringify([where, filtersOnly.bindings, scope?.revision]));
    const total = mediaTypeCounts.movies + mediaTypeCounts.episodes;
    const facetKey = scope?.revision ?? "";
    let facets = this.facets.get(facetKey);
    if (!facets) {
      facets = this.loadFacets(scope);
      this.facets.set(facetKey, facets);
      if (this.facets.size > 16) this.facets.delete(this.facets.keys().next().value!);
    }
    return { rows, total, mediaTypeCounts, hasMore: offset + rows.length < total, ...facets };
  }

  private count(where: string, bindings: SQLInputValue[], key: string) {
    // Counts depend on the filters, not the page. A bounded cache keeps
    // repeated requests from scanning every track for every page or client.
    const cached = this.counts.get(key);
    if (cached) return cached;
    const result = this.database
      .prepare(
        `
      SELECT count(*) FILTER (WHERE media_type = 'movie') movies,
             count(*) FILTER (WHERE media_type = 'episode') episodes
      FROM library_items WHERE ${where}
    `,
      )
      .get(...bindings) as { movies: number; episodes: number };
    this.counts.set(key, result);
    return result;
  }

  private loadFacets(scope?: QueryScope) {
    const predicate = scope ? membership : "1";
    const bindings = scope ? [scope.encodedIds] : [];
    const languages = (column: "primary_tracks" | "companion_tracks"): LibraryLanguageOption[] => {
      const rows = this.database
        .prepare(
          this.indexed
            ? `
        SELECT DISTINCT lookup.lang_key value FROM library_items
        JOIN library_track_lookup lookup ON lookup.item_id=library_items.id
        WHERE ${predicate} AND lookup.side='${column === "primary_tracks" ? "p" : "c"}' AND lookup.lang_key <> 'und'
      `
            : `
        SELECT DISTINCT json_extract(track.value, '$.language') value
        FROM library_items, json_each(${column}) track
        WHERE ${predicate} AND json_extract(track.value, '$.language') <> 'und'
      `,
        )
        .all(...bindings);
      const codes = new Set(rows.map(({ value }) => languageKey(typeof value === "string" ? value : null)));
      codes.delete("und");
      return [...codes]
        .map(value => ({ value, label: languageLabel(value) }))
        .toSorted((a, b) => a.label.localeCompare(b.label));
    };
    const types = new Set(
      this.database
        .prepare(`SELECT DISTINCT media_type FROM library_items WHERE ${predicate}`)
        .all(...bindings)
        .map(row => row.media_type),
    );
    return {
      contentTypes: [
        ...(types.has("movie") ? [{ value: "movie", label: "Movies" }] : []),
        ...(types.has("episode") ? [{ value: "series", label: "TV shows" }] : []),
      ],
      primaryLanguages: languages("primary_tracks"),
      companionLanguages: languages("companion_tracks"),
    };
  }
}
