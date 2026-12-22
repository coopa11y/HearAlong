import { posix } from "node:path";
import MarkdownIt from "markdown-it";
import appPackage from "../../package.json" with { type: "json" };
import { articles, pageHref } from "./catalog.mjs";

export const downloads = new Map([
  [".env.example", "env.example.txt"],
  ["compose.example.yaml", "compose.example.yaml"],
  ["examples/docker/arr-bindings.example.json", "arr-bindings.example.json"],
  ["examples/docker/external-arr-network.yaml", "external-arr-network.yaml"],
  ["examples/docker/pinned-controller.yaml", "pinned-controller.yaml"],
  ["examples/docker/pinned-images.yaml", "pinned-images.yaml"],
  ["examples/docker/pinned-worker.yaml", "pinned-worker.yaml"],
  ["examples/docker/split-libraries.yaml", "split-libraries.yaml"],
]);

const bySource = new Map(articles.map(article => [article.source, article.id]));
export function defaultSourceRevision(version) {
  // A prerelease checkout can be built before a tag exists. CI and pinned
  // source builds supply the exact commit, even when building a prerelease.
  return version.includes("-") ? "dev" : `v${version}`;
}

export function resolveDocumentationSource(repository = "https://github.com/coopa11y/HearAlong", revision) {
  if (
    typeof repository !== "string" ||
    repository !== repository.trim() ||
    !/^https:\/\/github\.com\/[a-z\d-]+\/[a-z\d_][a-z\d._-]*$/i.test(repository)
  ) {
    throw new Error("Wiki source URL must be an HTTPS GitHub repository URL.");
  }
  if (revision === undefined) return { repository, revision: defaultSourceRevision(appPackage.version) };
  if (
    typeof revision !== "string" ||
    revision !== revision.trim() ||
    !/^(?:[a-f\d]{40}|v\d+\.\d+\.\d+(?:-[a-z\d][a-z\d.-]*)?)$/i.test(revision)
  ) {
    throw new Error("Wiki source revision must be a full commit SHA or release tag.");
  }
  return { repository, revision };
}

const defaultSource = resolveDocumentationSource();
const markdown = new MarkdownIt({ html: false, linkify: false }).disable("image");
export const escape = markdown.utils.escapeHtml;

export function documentationHref(source, href, sourceRef = defaultSource) {
  if (href.startsWith("#") || /^(?:https?:\/\/|mailto:)/i.test(href)) return href;
  if (href.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
  const parts = /^([^?#]*)(.*)$/.exec(href);
  const file = decodeURIComponent(parts[1]);
  if (!file) return null;
  const normalized = posix.normalize(file.startsWith("/") ? file.slice(1) : posix.join(posix.dirname(source), file));
  if (normalized.startsWith("../") || normalized === ".." || normalized.includes("\\")) return null;
  const id = bySource.get(normalized) ?? bySource.get(posix.join(normalized, "README.md"));
  if (id) return pageHref(id) + parts[2];
  if (downloads.has(normalized)) return `./downloads/${downloads.get(normalized)}`;
  const sourcePath = normalized.split("/").map(encodeURIComponent).join("/");
  return `${sourceRef.repository}/blob/${sourceRef.revision}/${sourcePath}${parts[2]}`;
}

markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  const href = documentationHref(env.source, token.attrGet("href") ?? "", env.sourceRef);
  // Invalid or out-of-tree links remain readable text, not active navigation.
  token.attrSet("href", href ?? "#content");
  return renderer.renderToken(tokens, index, options);
};
markdown.renderer.rules.table_open = () =>
  '<div class="doc-table" role="region" aria-label="Scrollable table" tabindex="0"><table>\n';
markdown.renderer.rules.table_close = () => "</table></div>\n";
markdown.renderer.rules.heading_close = (tokens, index, options, env, renderer) => {
  const heading = renderer.renderToken(tokens, index, options);
  if (
    !env.embedded ||
    env.source !== "docs/troubleshooting.md" ||
    tokens[index - 2]?.attrGet("id") !== "check-the-browser-or-the-installation"
  )
    return heading;
  return heading + '<p><a href="../pwa-diagnostics.html">Check this browser and play a test sound</a></p>\n';
};

function plainText(inline) {
  return (inline.children ?? [])
    .map(token => (["softbreak", "hardbreak"].includes(token.type) ? " " : token.content))
    .join("");
}

function headingId(label, taken) {
  const base =
    label
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
      .replace(/ /g, "-") || "section";
  let id = base;
  for (let suffix = 1; taken.has(id); suffix++) id = `${base}-${suffix}`;
  taken.add(id);
  return id;
}

export function renderArticle(source, content, { embedded = false, sourceRef = defaultSource } = {}) {
  const env = { source, embedded, sourceRef };
  const tokens = markdown.parse(content, env);
  const taken = new Set(["content", "doc-search", "search-results", "on-this-page"]);
  const sections = [];
  const passages = [{ blocks: [] }];
  const body = [];
  let titleId;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type === "heading_open") {
      const label = plainText(tokens[index + 1]);
      const id = headingId(label, taken);
      if (token.tag === "h1" && !titleId) {
        titleId = id;
        index += 2;
        continue;
      }
      if (token.tag === "h2" || token.tag === "h3") sections.push({ id, label, level: Number(token.tag[1]) });
      else passages.at(-1).blocks.push(label);
      if (token.tag === "h2" || token.tag === "h3") passages.push({ id, heading: label, blocks: [] });
      token.attrSet("id", id);
      token.attrSet("tabindex", "-1");
      body.push(token, tokens[index + 1], tokens[index + 2]);
      index += 2;
      continue;
    }
    if (token.type === "inline" || token.type === "fence") {
      const text = (token.type === "inline" ? plainText(token) : token.content).trim().replace(/\s+/g, " ");
      if (text) passages.at(-1).blocks.push(text);
    }
    body.push(token);
  }
  return {
    titleId: titleId ?? headingId("article", taken),
    sections,
    passages,
    html: markdown.renderer.render(body, markdown.options, env),
  };
}
