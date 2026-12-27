import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import MiniSearch from "minisearch";
import { createDocSearch } from "../../apps/web/docs-site/search-ranking.js";
import { buildDocumentation } from "./build.mjs";
import { noMatchQueries, searchCases } from "./search-cases.mjs";

const sameDestination = (href, expected) =>
  href.endsWith(expected) || (!expected.includes("#") && href.split("#")[0].endsWith(expected));
const destination = target => {
  const [page, anchor] = target.split("#");
  return `./${page}.html${anchor ? `#${anchor}` : ""}`;
};

test("the packaged Wiki meets relevance expectations across listener, admin, developer and off-topic queries", async () => {
  const out = await mkdtemp(join(tmpdir(), "hearalong-search-relevance-"));
  try {
    await buildDocumentation(out);
    const index = JSON.parse(await readFile(join(out, "search-index.json"), "utf8"));
    const search = createDocSearch(index, MiniSearch);
    const failures = [];
    const queries = [...searchCases.flatMap(([, , variants]) => variants), ...noMatchQueries];
    assert.ok(queries.length >= 110, "Keep broad relevance coverage.");
    assert.equal(new Set(queries.map(query => query.toLowerCase())).size, queries.length, "Count unique queries only.");
    for (const [target, maxRank, variants] of searchCases) {
      for (const query of variants) {
        const { results } = search(query);
        const actual = results.map(result => result.href);
        const rank = actual.findIndex(href => sameDestination(href, destination(target))) + 1;
        if (!rank || rank > maxRank)
          failures.push(
            `${query} → expected ${target} in top ${maxRank}; got ${actual.slice(0, 4).join(", ") || "no results"}`,
          );
        assert.equal(
          new Set(actual.map(href => href.split("#")[0])).size,
          actual.length,
          `Duplicate article for ${query}`,
        );
      }
    }
    for (const query of noMatchQueries) {
      const { results } = search(query);
      if (results.length) failures.push(`${query} → expected no results; got ${results[0].href}`);
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  } finally {
    await rm(out, { force: true, recursive: true });
  }
});
