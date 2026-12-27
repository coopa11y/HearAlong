import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import MiniSearch from "minisearch";
import { createDocSearch } from "../../apps/web/docs-site/search-ranking.js";
import { readSearchState, writeSearchState } from "../../apps/web/docs-site/search-state.js";
import { buildDocumentation } from "./build.mjs";
import { groups } from "./catalog.mjs";

test("Wiki URLs retain only categories; queries are private to a tab", () => {
  const categories = new Set(groups.map(group => group.id));
  const initial = new URL("https://example.test/docs/index.html?other=value");
  const shared = writeSearchState(initial, { query: "no sound", category: "troubleshooting" });
  assert.equal(shared.searchParams.has("q"), false);
  assert.deepEqual(readSearchState(shared, categories), { query: "", category: "troubleshooting" });
  assert.deepEqual(readSearchState(shared, categories, { query: "no sound" }), {
    query: "no sound",
    category: "troubleshooting",
  });
  assert.equal(shared.searchParams.get("other"), "value");
  const broader = writeSearchState(shared, { query: "no sound", category: "" });
  assert.deepEqual(readSearchState(broader, categories), { query: "", category: "" });
  assert.equal(broader.searchParams.has("category"), false);
  assert.deepEqual(readSearchState(new URL("https://example.test/?q=decoder&category=unknown"), categories), {
    query: "",
    category: "",
  });
});

test("an out-of-category exact match does not suppress an in-category fuzzy match", () => {
  const search = createDocSearch(
    [
      { href: "./setup.html", title: "Decoder", category: "install", passages: [{ blocks: ["Decoder"] }] },
      { href: "./help.html", title: "Decodr", category: "troubleshooting", passages: [{ blocks: ["Decodr"] }] },
    ],
    MiniSearch,
  );
  assert.equal(search("decoder").results[0]?.href, "./setup.html");
  const scoped = search("decoder", "troubleshooting");
  assert.equal(scoped.approximate, true);
  assert.deepEqual(
    scoped.results.map(result => result.href),
    ["./help.html"],
  );
  assert.deepEqual(search("decoder", "listening").results, []);
});
test("Wiki search ranks real guide sections, tolerates typos, and drops irrelevant mentions", async () => {
  const out = await mkdtemp(join(tmpdir(), "hearalong-search-"));
  try {
    await buildDocumentation(out);
    const search = createDocSearch(JSON.parse(await readFile(join(out, "search-index.json"), "utf8")), MiniSearch);
    for (const query of [
      "audio description",
      "audio descriptions",
      "AD",
      "descriptive audio",
      "audo descriotions",
      "how do I turn on audio description?",
    ]) {
      const { results } = search(query);
      assert.equal(results[0]?.href, "./using-hearalong.html#play-audio-description-through-headphones", query);
      assert.match(results[0].excerpt, /Audio options/, query);
      assert.ok(!results.some(result => result.href.startsWith("./attribution.html")), query);
    }
    assert.equal(search("audo descriotions").approximate, true);
    assert.ok(
      search("audio descrip", "", { prefix: true }).results.some(result =>
        result.href.startsWith("./using-hearalong.html"),
      ),
    );
    assert.equal(search("audio descrip", "not-a-category", { prefix: true }).results.length, 0);
    assert.equal(search("audio descriptions").approximate, false);
    for (const [query, page] of [
      ["ALIGNED_AUDIO_PATH", "prepared-audio-storage"],
      ["companion audio out of sync", "troubleshooting"],
      ["reset owner password", "administration"],
      ["Sonarr Radarr", "arr-integration"],
    ]) {
      const first = search(query).results[0];
      assert.equal(first?.href.split("#")[0], `./${page}.html`, query);
    }
    const symptoms = {
      "check-the-browser-or-the-installation": [
        "diagnostics tab",
        "how do I play a test sound",
        "PWA diagnostics",
        "offline cache",
      ],
      "the-app-is-unhealthy": [
        "decoder offline",
        "the audio decoder is unavailable",
        "app health check",
        "decoder socket missing",
        "decodr offline",
      ],
      "media-server-connection-test-fails": [
        "connection test failed",
        "media server not connecting",
        "Jellyfin certificate error",
        "invalid API key",
      ],
      "plex-playback-controls-are-missing": [
        "Plex remote controls not working",
        "cannot pause Plex",
        "Plex TV controls missing",
      ],
      "no-active-playback-appears": [
        "TV doesn't show up",
        "no TV session",
        "my playback device is missing",
        "Now Playing empty",
      ],
      "media-is-found-but-audio-cannot-load": [
        "no sound",
        "headphones are silent",
        "load failed",
        "no companion audio",
        "why is my headphone audio not playing",
      ],
      "headphone-audio-keeps-buffering": [
        "audio buffering",
        "choppy headphone sound",
        "my headphones keep pausing",
        "audio cuts out",
      ],
      "companion-audio-is-out-of-sync": [
        "my headphones are out of sync",
        "sound drifts out of sync",
        "growing audio delay",
        "sync after seeking",
      ],
      "mobile-audio-stops-in-the-background": [
        "audio stops when I lock my phone",
        "audio stops when the screen locks",
        "background playback stops",
        "sound stops in the background",
        "Android lock screen audio stops",
      ],
      "arr-search-does-not-start-or-finish": [
        "Radarr search stuck",
        "our Sonarr search is not working",
        "Radarr import stuck",
        "audio missing after import",
      ],
      "ask-for-help": ["copy support summary", "report a problem", "sanitized logs for a bug report"],
    };
    for (const [anchor, queries] of Object.entries(symptoms)) {
      for (const query of queries) {
        assert.equal(search(query).results[0]?.href, `./troubleshooting.html#${anchor}`, query);
        assert.equal(search(query, "troubleshooting").results[0]?.href, `./troubleshooting.html#${anchor}`, query);
      }
    }
    assert.deepEqual(search("zorbium switchboard"), { results: [], approximate: false });
    assert.deepEqual(search("zxqvnonexistent"), { results: [], approximate: false });
  } finally {
    await rm(out, { force: true, recursive: true });
  }
});
