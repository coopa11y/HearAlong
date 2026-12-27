import { lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { articles, pageHref } from "./catalog.mjs";
import { downloads, renderArticle, resolveDocumentationSource } from "./markdown.mjs";
import { renderIndex, renderPage } from "./layout.mjs";
import { annotateSearchPassages } from "./search-topics.mjs";

const repo = resolve(import.meta.dirname, "../..");
const searchEngine = fileURLToPath(import.meta.resolve("minisearch"));
const assets = new Map([
  ["theme.css", "apps/web/public/theme.css"],
  ["appearance.js", "apps/web/public/appearance.js"],
  ["documentation.css", "apps/web/docs-site/documentation.css"],
  ["documentation-search.js", "apps/web/docs-site/search.js"],
  ["messages.js", "apps/web/src/messages.js"],
  ["search-state.js", "apps/web/docs-site/search-state.js"],
  ["search-ranking.js", "apps/web/docs-site/search-ranking.js"],
  ["search-suggestions.js", "apps/web/src/search/suggestions.js"],
  ["search-suggestions.css", "apps/web/src/search/suggestions.css"],
  ...[...downloads].map(([source, name]) => [`downloads/${name}`, source]),
]);

async function readInput(root, source) {
  const file = resolve(root, source);
  const info = await lstat(file);
  if (!info.isFile() || info.size > 1_000_000 || (await realpath(file)) !== file) {
    throw new Error(`Documentation input must be a small, regular repository file: ${source}`);
  }
  return readFile(file);
}

async function output(root, filename, content) {
  const file = join(root, filename);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

async function removeRetiredArticles(target, currentIndex) {
  let previousIndex;
  try {
    previousIndex = JSON.parse(await readFile(join(target, "search-index.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const current = new Set(currentIndex.map(row => row.href));
  const retired = new Set(
    previousIndex
      .map(row => row.href)
      .filter(
        href =>
          typeof href === "string" &&
          /^\.\/[a-z0-9][a-z0-9-]*\.html$/.test(href) &&
          href !== "./index.html" &&
          !current.has(href),
      ),
  );
  await Promise.all([...retired].map(href => rm(join(target, href), { force: true })));
}

export async function buildDocumentation(
  target,
  {
    standalone = false,
    sourceUrl = process.env.HEARALONG_DOCS_SOURCE_URL || undefined,
    sourceRevision = process.env.HEARALONG_DOCS_SOURCE_REVISION || undefined,
  } = {},
) {
  const sourceRef = resolveDocumentationSource(sourceUrl, sourceRevision);
  const sourceRoot = await realpath(repo);
  const bytes = await Promise.all(articles.map(article => readInput(sourceRoot, article.source)));
  const pages = articles.map((article, index) =>
    renderArticle(article.source, bytes[index].toString("utf8"), { embedded: !standalone, sourceRef }),
  );
  const searchIndex = articles.map((article, index) => ({
    href: pageHref(article.id),
    title: article.name,
    description: article.description,
    group: article.group,
    category: article.category,
    passages: annotateSearchPassages(article, pages[index].passages),
  }));
  await removeRetiredArticles(target, searchIndex);
  await Promise.all([
    output(target, "index.html", renderIndex(standalone, sourceRef.repository)),
    output(target, "search-index.json", JSON.stringify(searchIndex)),
    readFile(searchEngine).then(content => output(target, "minisearch.js", content)),
    readFile(resolve(dirname(searchEngine), "../../LICENSE.txt")).then(content =>
      output(target, "MiniSearch-LICENSE.txt", content),
    ),
    ...articles.map((article, index) => {
      const adjacent = offset =>
        articles[index + offset]?.category === article.category ? articles[index + offset] : undefined;
      return output(
        target,
        `${article.id}.html`,
        renderPage(article, pages[index], adjacent(-1), adjacent(1), {
          standalone,
          sourceUrl: sourceRef.repository,
        }),
      );
    }),
    ...[...assets].map(async ([name, source]) => output(target, name, await readInput(sourceRoot, source))),
  ]);
  return articles.length;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const flags = process.argv.slice(2);
  const standalone = flags[0] === "--standalone";
  if (flags.length > 1 || (flags.length && !["--standalone", "--dev"].includes(flags[0]))) {
    throw new Error("Use build.mjs with --dev, --standalone, or no arguments.");
  }
  const target = resolve(
    repo,
    standalone ? "dist/documentation" : flags[0] === "--dev" ? "apps/web/.docs-dev" : "apps/web/dist/docs",
  );
  const count = await buildDocumentation(target, { standalone });
  console.log(`Built ${count} documentation articles in ${target}.`);
}
