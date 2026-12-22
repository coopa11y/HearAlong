import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { languageBase } from "@hearalong/shared";
import { expect, it } from "vitest";
import { LibraryQueries } from "./library-query.js";

const cases = JSON.parse(
  readFileSync(new URL("../../../ops/preparation/language_contract_cases.json", import.meta.url), "utf8"),
) as string[][];
it.each(cases)("normalizes %s to %s across the app and worker", (input, expected) => {
  expect(languageBase(input)).toBe(expected);
});

it("matches legacy stored language tags without rescanning, while keeping both filters on the same track", () => {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(`CREATE TABLE library_items (
      id TEXT, title TEXT, series_name TEXT, season_number INTEGER, episode_number INTEGER,
      media_type TEXT, primary_tracks TEXT, companion_tracks TEXT
    )`);
    const write = database.prepare("INSERT INTO library_items VALUES (?, ?, NULL, NULL, NULL, 'movie', ?, ?)");
    const primary = JSON.stringify([{ language: "wel" }]);
    write.run("match", "Matches", primary, JSON.stringify([{ language: "ice", audioDescription: true }]));
    write.run(
      "not-match",
      "Does not match",
      primary,
      JSON.stringify([
        { language: "ice", audioDescription: false },
        { language: "eng", audioDescription: true },
      ]),
    );
    const page = new LibraryQueries(database).page<{ id: string }>({
      primaryLanguage: "cy",
      companion: "isl",
      trackType: "description",
    });
    expect(page.rows.map(row => row.id)).toEqual(["match"]);
    expect(page.total).toBe(1);
    expect(page.primaryLanguages).toEqual([{ value: "cy", label: "Welsh" }]);
    expect(page.companionLanguages).toContainEqual({ value: "is", label: "Icelandic" });
    expect(database.prepare("SELECT primary_tracks FROM library_items LIMIT 1").get()?.primary_tracks).toBe(primary);
  } finally {
    database.close();
  }
});

it("distinguishes script and regional tags but accepts a language-wide filter", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE library_items(id TEXT, title TEXT, series_name TEXT, season_number INTEGER, episode_number INTEGER, media_type TEXT, primary_tracks TEXT, companion_tracks TEXT)",
    );
    const write = db.prepare("INSERT INTO library_items VALUES(?, ?, NULL, NULL, NULL, 'movie', ?, ?)");
    for (const [id, primary, companion] of [
      ["simplified", "chi_Hans", "zh-Hans"],
      ["traditional", "zh-Hant", "zho_hant"],
    ]) {
      write.run(
        id!,
        id!,
        JSON.stringify([{ language: primary }]),
        JSON.stringify([{ language: companion, audioDescription: true }]),
      );
    }
    const queries = new LibraryQueries(db);
    const ids = (primaryLanguage: string, companion: string) =>
      queries.page<{ id: string }>({ primaryLanguage, companion, trackType: "description" }).rows.map(({ id }) => id);
    expect(ids("zh-Hans", "zh")).toEqual(["simplified"]);
    expect(ids("zh", "zh-Hant")).toEqual(["traditional"]);
    expect(ids("zh-Hant", "zh-Hans")).toEqual([]);
    expect(ids("zho", "chi")).toEqual(["simplified", "traditional"]);
    expect(queries.page({ primaryLanguage: "zh" }).primaryLanguages).toEqual([
      { value: "zh-hans", label: "Simplified Chinese" },
      { value: "zh-hant", label: "Traditional Chinese" },
    ]);
  } finally {
    db.close();
  }
});
