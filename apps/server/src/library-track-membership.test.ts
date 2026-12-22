import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { LibraryQueries, type LibraryFilters } from "./library-query.js";

it("backfills old catalogs without changing scoped pages or facets, and rolls edits back atomically", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE library_items (id TEXT PRIMARY KEY, media_type TEXT, title TEXT, series_name TEXT,
      season_number INTEGER, episode_number INTEGER, primary_tracks TEXT, companion_tracks TEXT, companion_status TEXT)`);
    const insert = db.prepare("INSERT INTO library_items VALUES(?,?,?,NULL,NULL,NULL,?,?,?)");
    const audio = (language: string, audioDescription = false) => ({ language, audioDescription });
    const add = (id: string, language: string, tracks: ReturnType<typeof audio>[], type = "movie") =>
      insert.run(
        id,
        type,
        id,
        JSON.stringify([audio(language)]),
        JSON.stringify(tracks),
        tracks.length ? "ready" : "missing",
      );
    add("movie", "eng", [audio("spa-MX"), audio("spa", true)]);
    add("episode", "en-US", [audio("es-MX", true)], "episode");
    add("unshared", "en-US", [audio("swe")]);
    add("missing", "en-US", []);
    const scope = (ids: string[]) => ({ revision: ids.join(","), encodedIds: JSON.stringify(ids) });
    const profiles = [scope(["movie", "episode", "missing"]), scope(["unshared"]), scope([])];
    const filters: LibraryFilters[] = [
      { primaryLanguage: "en", companion: "es", trackType: "standard" },
      { primaryLanguage: "en-US", companion: "es-MX", trackType: "description" },
      { primaryLanguage: "*", companion: "missing" },
      { primaryLanguage: "*", limit: 1, offset: 1 },
    ];
    const previous = new LibraryQueries(db, true);
    const baseline = profiles.map(profile => filters.map(filter => previous.page(filter, profile)));
    const indexed = new LibraryQueries(db);
    expect(profiles.map(profile => filters.map(filter => indexed.page(filter, profile)))).toEqual(baseline);
    expect(indexed.page(filters[0]!, scope([])).total).toBe(0);
    expect(indexed.page(filters[0]!, profiles[0]).companionLanguages.map(language => language.value)).not.toContain(
      "sv",
    );
    db.exec("BEGIN IMMEDIATE");
    db.prepare("UPDATE library_items SET companion_tracks=? WHERE id='movie'").run(JSON.stringify([audio("es", true)]));
    db.exec("DELETE FROM library_items WHERE id='episode'; ROLLBACK;");
    indexed.invalidateFacets();
    expect(indexed.page(filters[0]!, profiles[0])).toEqual(baseline[0]![0]);
    db.prepare("UPDATE library_items SET companion_tracks=? WHERE id='movie'").run(JSON.stringify([audio("es", true)]));
    db.exec("DELETE FROM library_items WHERE id='episode'");
    indexed.invalidateFacets();
    expect(indexed.page(filters[0]!, profiles[0]).total).toBe(0);
    expect(db.prepare("SELECT count(*) n FROM library_track_lookup WHERE item_id='episode'").get()?.n).toBe(0);
    expect(new LibraryQueries(db, true).page(filters[0]!, profiles[0]).total).toBe(0);
  } finally {
    db.close();
  }
});
