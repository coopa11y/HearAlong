import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import MiniSearch from "minisearch";
import appPackage from "../../package.json" with { type: "json" };
import { createDocSearch } from "../../apps/web/docs-site/search-ranking.js";
import { readSearchState, writeSearchState } from "../../apps/web/docs-site/search-state.js";
import { buildDocumentation } from "./build.mjs";
import { articles, groups } from "./catalog.mjs";
import { documentationHref, renderArticle, resolveDocumentationSource } from "./markdown.mjs";

test("the documentation allowlist contains all authored guides and no repeated paths or routes", async () => {
  const sources = new Set(articles.map(article => article.source));
  const slugs = new Set(articles.map(article => article.id));
  assert.equal(sources.size, articles.length);
  assert.equal(slugs.size, articles.length);
  const docs = resolve(import.meta.dirname, "../../docs");
  const authored = (await readdir(docs, { recursive: true })).map(name => name.replaceAll("\\", "/")).filter(name => name.endsWith(".md"));
  assert.deepEqual(authored.map(name => `docs/${name}`).sort(), [...sources].filter(name => name.startsWith("docs/")).sort());
});

test("guide links resolve against their source instead of depending on GitHub", () => {
  assert.equal(documentationHref("docs/reference/configuration.md", "../prepared-audio-storage.md#use-a-different-disk-or-share"),
    "./prepared-audio-storage.html#use-a-different-disk-or-share");
  assert.equal(documentationHref("docs/plugins.md", "../compose.example.yaml"), "./downloads/compose.example.yaml");
  assert.equal(documentationHref("README.md", "docs/"), "./documentation-index.html");
  assert.equal(documentationHref("docs/plugins.md", "../../../not-in-the-repository"), null);
});

test("Wiki source fallbacks use the build commit or release tag, without changing local links", () => {
  const revision = "f".repeat(40);
  const source = resolveDocumentationSource("https://github.com/example/HearAlong", revision);
  assert.equal(documentationHref("README.md", "LICENSE", source), `https://github.com/example/HearAlong/blob/${revision}/LICENSE`);
  const html = renderArticle("README.md", "# Guide\n\n[Source license](LICENSE) and [setup](docs/getting-started.md).",
    { sourceRef: source }).html;
  assert.ok(html.includes(`/blob/${revision}/LICENSE`));
  assert.ok(html.includes("./getting-started.html"));
  assert.equal(documentationHref("README.md", "LICENSE"),
    `https://github.com/coopa11y/HearAlong/blob/v${appPackage.version}/LICENSE`);
  assert.throws(() => resolveDocumentationSource("https://example.test/project", revision), /GitHub repository URL/);
  assert.throws(() => resolveDocumentationSource(undefined, "main"), /commit SHA or release tag/);
});

test("the repository index and bundled Wiki agree on the home of every guide", async () => {
  const readme = await readFile(resolve(import.meta.dirname, "../../docs/README.md"), "utf8");
  const entries = [...readme.matchAll(/^## ([^\r\n]+)\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)];
  assert.deepEqual(entries.map(match => match[1]), [...groups.map(group => group.title), "Terms"]);
  assert.equal(new Set(groups.map(group => group.id)).size, groups.length);
  for (const [index, group] of groups.entries()) {
    const linked = [...entries[index][2].matchAll(/^- \[[^\]]+\]\(([^)]+)\)/gm)]
      .map(match => posix.normalize(posix.join("docs", match[1])));
    assert.deepEqual(linked, group.articles.filter(article => article.id !== "documentation-index").map(article => article.source), group.title);
  }
});

test("Wiki URLs retain only categories; queries are private to a tab", () => {
  const categories = new Set(groups.map(group => group.id));
  const initial = new URL("https://example.test/docs/index.html?other=value");
  const shared = writeSearchState(initial, { query: "no sound", category: "troubleshooting" });
  assert.equal(shared.searchParams.has("q"), false);
  assert.deepEqual(readSearchState(shared, categories), { query: "", category: "troubleshooting" });
  assert.deepEqual(readSearchState(shared, categories, { query: "no sound" }), { query: "no sound", category: "troubleshooting" });
  assert.equal(shared.searchParams.get("other"), "value");
  const broader = writeSearchState(shared, { query: "no sound", category: "" });
  assert.deepEqual(readSearchState(broader, categories), { query: "", category: "" });
  assert.equal(broader.searchParams.has("category"), false);
  assert.deepEqual(readSearchState(new URL("https://example.test/?q=decoder&category=unknown"), categories),
    { query: "", category: "" });
});

test("an out-of-category exact match does not suppress an in-category fuzzy match", () => {
  const search = createDocSearch([
    { href: "./setup.html", title: "Decoder", category: "install", passages: [{ blocks: ["Decoder"] }] },
    { href: "./help.html", title: "Decodr", category: "troubleshooting", passages: [{ blocks: ["Decodr"] }] },
  ], MiniSearch);
  assert.equal(search("decoder").results[0]?.href, "./setup.html");
  const scoped = search("decoder", "troubleshooting");
  assert.equal(scoped.approximate, true);
  assert.deepEqual(scoped.results.map(result => result.href), ["./help.html"]);
  assert.deepEqual(search("decoder", "listening").results, []);
});

test("browser diagnostics is linked from the bundled troubleshooting guide only", () => {
  const article = articles.find(item => item.id === "troubleshooting");
  const heading = "# Troubleshooting\n\n## Check the browser or the installation";
  assert.match(renderArticle(article.source, heading, { embedded: true }).html,
    /Check the browser or the installation<\/h2>\s*<p><a href="\.\.\/pwa-diagnostics\.html"/);
  assert.doesNotMatch(renderArticle(article.source, heading).html, /pwa-diagnostics/);
});

test("markdown renders semantic markup without allowing raw HTML and supplies stable duplicate anchors", () => {
  const page = renderArticle("docs/sample.md", "# Sample\n\n## Use `audio`\n\n<p>Untrusted markup</p>\n\n## Use audio\n\n| Option | Use |\n| --- | --- |\n| A | B |");
  assert.equal(page.titleId, "sample");
  assert.deepEqual(page.sections.map(section => section.id), ["use-audio", "use-audio-1"]);
  assert.match(page.html, /&lt;p&gt;Untrusted markup&lt;\/p&gt;/);
  assert.match(page.html, /<table>/);
  assert.doesNotMatch(page.html, /<h1/);
});

test("static build has a complete searchable catalog, valid page anchors, and local templates", async () => {
  const out = await mkdtemp(join(tmpdir(), "hearalong-docs-"));
  const html = name => readFile(join(out, name), "utf8");
  try {
    assert.equal(await buildDocumentation(out, { standalone: true }), articles.length);
    const welcome = await html("index.html");
    assert.match(welcome, /<h1>Documentation<\/h1>/);
    assert.match(welcome, /HearAlong on GitHub/);
    assert.doesNotMatch(welcome, /name="q"/);
    assert.match(welcome, /aria-describedby="search-status"/);
    assert.match(welcome, /<label for="doc-category">Search in<\/label>/);
    assert.match(welcome, /<option value="">All categories<\/option>/);
    assert.match(welcome, /id="skip-search-results"[^>]*hidden>Skip to results/);
    assert.ok(welcome.indexOf('role="search"') < welcome.indexOf('id="browse-guides"'));
    assert.doesNotMatch(welcome, /aria-label="Documentation topics"|Popular guides/);
    for (const group of groups) assert.match(welcome, new RegExp(`data-doc-category="${group.id}"`));
    const search = JSON.parse(await html("search-index.json"));
    assert.equal(search.length, articles.length);
    const privateHistory = /\b(?:private[\s-]+beta|pre-1\.0-upgrade|0\.\d+\.\d+-(?:beta|preview))\b/i;
    assert.doesNotMatch(JSON.stringify(search), privateHistory);
    assert.ok(search.some(row => row.title === "Prepared audio storage"
      && row.passages.some(passage => passage.blocks.some(block => block.includes("ALIGNED_AUDIO_PATH")))));
    const pages = new Map(await Promise.all(articles.map(async item => [`${item.id}.html`, await html(`${item.id}.html`)])));
    for (const [name, page] of pages) {
      assert.equal([...page.matchAll(/<h1\b/g)].length, 1, name);
      assert.match(page, /src="\.\/documentation-search\.js"/, name);
      assert.match(page, /id="doc-suggestions"[^>]*role="listbox"[^>]*hidden/, name);
      assert.doesNotMatch(page, privateHistory, name);
      const search = page.indexOf('role="search"');
      assert.ok(search >= 0 && search < page.indexOf('aria-label="Documentation topics"'), name);
      if (page.includes('id="on-this-page"')) assert.ok(search < page.indexOf('id="on-this-page"'), name);
      for (const match of page.matchAll(/href="(?:\.\/([a-z0-9.-]+\.html))?#([^"&]+)"/g)) {
        const id = decodeURIComponent(match[2]);
        const destination = match[1] === "index.html" ? welcome : pages.get(match[1] ?? name);
        assert.ok(destination?.includes(`id="${id}"`), `${name} -> ${match[0]}`);
      }
    }
    assert.match(await html("downloads/compose.example.yaml"), /^services:/);
    assert.match(await html("MiniSearch-LICENSE.txt"), /Permission is hereby granted/);
    const shippedEngine = (await import(`data:text/javascript;base64,${Buffer.from(await html("minisearch.js")).toString("base64")}`)).default;
    assert.equal(typeof shippedEngine, "function");
    assert.match(await html("search-suggestions.js"), /export function connectSuggestions/);
    assert.match(await html("search-suggestions.css"), /\[aria-selected="true"\]/);
    for (const row of search) {
      assert.equal(row.category, articles.find(article => `./${article.id}.html` === row.href)?.category);
      for (const passage of row.passages.filter(item => item.id)) {
        assert.ok(pages.get(row.href.slice(2))?.includes(`id="${passage.id}"`), `${row.title} → ${passage.heading}`);
      }
    }
  } finally { await rm(out, { force: true, recursive: true }); }
});

test("Wiki search ranks real guide sections, tolerates typos, and drops irrelevant mentions", async () => {
  const out = await mkdtemp(join(tmpdir(), "hearalong-search-"));
  try {
    await buildDocumentation(out);
    const search = createDocSearch(JSON.parse(await readFile(join(out, "search-index.json"), "utf8")), MiniSearch);
    for (const query of ["audio description", "audio descriptions", "AD", "descriptive audio",
      "audo descriotions", "how do I turn on audio description?"]) {
      const { results } = search(query);
      assert.equal(results[0]?.href, "./using-hearalong.html#play-audio-description-through-headphones", query);
      assert.match(results[0].excerpt, /Audio options/, query);
      assert.ok(!results.some(result => result.href.startsWith("./attribution.html")), query);
    }
    assert.equal(search("audo descriotions").approximate, true);
    assert.ok(search("audio descrip", "", { prefix: true }).results.some(result => result.href.startsWith("./using-hearalong.html")));
    assert.equal(search("audio descrip", "not-a-category", { prefix: true }).results.length, 0);
    assert.equal(search("audio descriptions").approximate, false);
    for (const [query, page] of [["ALIGNED_AUDIO_PATH", "prepared-audio-storage"], ["companion audio out of sync", "troubleshooting"],
      ["reset owner password", "administration"], ["Sonarr Radarr", "arr-integration"]]) {
      const first = search(query).results[0];
      assert.equal(first?.href.split("#")[0], `./${page}.html`, query);
    }
    const symptoms = {
      "check-the-browser-or-the-installation": ["diagnostics tab", "how do I play a test sound", "PWA diagnostics", "offline cache"],
      "the-app-is-unhealthy": ["decoder offline", "the audio decoder is unavailable", "app health check", "decoder socket missing", "decodr offline"],
      "media-server-connection-test-fails": ["connection test failed", "media server not connecting", "Jellyfin certificate error", "invalid API key"],
      "plex-playback-controls-are-missing": ["Plex remote controls not working", "cannot pause Plex", "Plex TV controls missing"],
      "no-active-playback-appears": ["TV doesn't show up", "no TV session", "my playback device is missing", "Now Playing empty"],
      "media-is-found-but-audio-cannot-load": ["no sound", "headphones are silent", "load failed", "no companion audio", "why is my headphone audio not playing"],
      "headphone-audio-keeps-buffering": ["audio buffering", "choppy headphone sound", "my headphones keep pausing", "audio cuts out"],
      "companion-audio-is-out-of-sync": ["my headphones are out of sync", "sound drifts out of sync", "growing audio delay", "sync after seeking"],
      "mobile-audio-stops-in-the-background": ["audio stops when I lock my phone", "audio stops when the screen locks",
        "background playback stops", "sound stops in the background", "Android lock screen audio stops"],
      "arr-search-does-not-start-or-finish": ["Radarr search stuck", "our Sonarr search is not working", "Radarr import stuck", "audio missing after import"],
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
  } finally { await rm(out, { force: true, recursive: true }); }
});

test("rebuilding removes retired articles without removing unrelated files", async () => {
  const out = await mkdtemp(join(tmpdir(), "hearalong-docs-"));
  try {
    await writeFile(join(out, "search-index.json"), JSON.stringify([{ href: "./retired-guide.html" }]));
    await writeFile(join(out, "retired-guide.html"), "Retired guide");
    await writeFile(join(out, "unrelated.html"), "Do not remove this file");
    await buildDocumentation(out);
    await assert.rejects(readFile(join(out, "retired-guide.html")), { code: "ENOENT" });
    assert.equal(await readFile(join(out, "unrelated.html"), "utf8"), "Do not remove this file");
  } finally { await rm(out, { force: true, recursive: true }); }
});
