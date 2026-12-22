import { categoryHref, groups, pageHref } from "./catalog.mjs";
import { escape } from "./markdown.mjs";

const home = "./index.html";
const searchIcon =
  '<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg>';
const articleLink = (article, current) =>
  `<a href="${pageHref(article.id)}"${article.id === current ? ' aria-current="page"' : ""}>${escape(article.name)}</a>`;

function topics(current, headingTag = "h2") {
  return groups
    .map(
      group => `<section class="topic-group" data-doc-category="${group.id}"><${headingTag}>${escape(group.title)}</${headingTag}>
    <ul>${group.articles.map(article => `<li>${articleLink(article, current)}</li>`).join("")}</ul></section>`,
    )
    .join("");
}

function search(isArticle) {
  return `<noscript>Search needs JavaScript. Browse the documentation topics instead.</noscript>
    <form hidden class="doc-search" action="${home}" method="get" role="search">
    <div class="search-row">
    <div class="search-field"><label for="doc-search">Search documentation</label>
      <div class="search-input suggestion-anchor">${searchIcon}<input id="doc-search" type="search" maxlength="120" autocomplete="off" placeholder="Search documentation">
        <ul id="doc-suggestions" class="search-suggestions" role="listbox" aria-label="Documentation suggestions" hidden></ul></div></div>
    <div class="search-scope"><label for="doc-category">Search in</label>
      <select id="doc-category" name="category"><option value="">All categories</option>
        ${groups.map(group => `<option value="${group.id}">${escape(group.title)}</option>`).join("")}</select></div>
    <button type="submit">Search</button></div>
    ${isArticle ? '<p id="search-status" class="sr-only" role="status"></p>' : '<button id="skip-search-results" class="doc-secondary skip-search-results" type="button" hidden>Skip to results</button>'}
    </form>`;
}

function shell(name, content, { id, standalone = false, sourceUrl } = {}) {
  const title = id ? `${escape(name)} · HearAlong documentation` : "HearAlong documentation";
  const backlink = standalone
    ? `<a href="${escape(sourceUrl)}">HearAlong on GitHub</a>`
    : '<a href="../">Back to HearAlong</a>';
  const body = id
    ? `<div class="doc-layout">
    <div class="doc-content">${content}</div>
    <nav class="doc-sidebar" aria-label="Documentation topics">${topics(id)}</nav>
    <details class="mobile-topics"><summary>Documentation topics</summary><nav aria-label="Documentation topics">${topics(id)}</nav></details>
  </div>`
    : `<div class="doc-content">${content}</div>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#0b141e">
  <script src="./appearance.js"></script><link rel="stylesheet" href="./theme.css"><title>${title}</title>
  <link rel="stylesheet" href="./documentation.css"><link rel="stylesheet" href="./search-suggestions.css">
  <script type="module" src="./documentation-search.js"></script></head>
<body><a class="skip-link" href="#content">Skip to content</a>
  <header class="site-header"><div class="brand"><strong>HearAlong</strong><a href="${home}"${id ? "" : ' aria-current="page"'}>Documentation</a></div>${backlink}</header>
  <main class="doc-main" id="content" tabindex="-1">
    <div class="doc-lead">${id ? "" : "<h1>Documentation</h1>"}${search(Boolean(id))}</div>
    ${body}
  </main>
</body></html>\n`;
}

export function renderIndex(standalone, sourceUrl) {
  return shell(
    "Documentation",
    `<p id="search-status"></p>
    <section id="search-results" aria-labelledby="results-heading" hidden><h2 id="results-heading" aria-describedby="search-status" tabindex="-1">Search results</h2>
      <button class="doc-secondary" id="search-all-docs" type="button" hidden>Search all docs</button>
      <ul class="guide-list" id="results-list"></ul></section>
    <section id="browse-guides" class="all-guides" aria-labelledby="browse-heading">
      <h2 id="browse-heading">Browse all documentation</h2><div class="guide-groups">${topics(undefined, "h3")}</div>
    </section>`,
    { standalone, sourceUrl },
  );
}

export function renderPage(article, rendered, previous, next, { standalone, sourceUrl }) {
  const outline = rendered.sections.length
    ? `<nav class="page-outline" aria-labelledby="on-this-page"><h2 id="on-this-page">On this page</h2>
    <ul>${rendered.sections.map(({ id, label, level }) => `<li class="outline-level-${level}"><a href="#${encodeURIComponent(id)}">${escape(label)}</a></li>`).join("")}</ul></nav>`
    : "";
  const pagination = (item, label) =>
    item ? `<a href="${pageHref(item.id)}">${label}: ${escape(item.name)}</a>` : "<span></span>";
  return shell(
    article.name,
    `<nav class="breadcrumb" aria-label="Breadcrumb"><a href="${home}">Documentation</a>
    <span aria-hidden="true">/</span><a href="${categoryHref(article.category)}">${escape(article.group)}</a></nav>
    <a id="back-to-results" href="${home}#results-heading" hidden>Back to results</a>
    <div class="reader"><h1 id="${escape(rendered.titleId)}">${escape(article.name)}</h1>${outline}
      <article aria-labelledby="${escape(rendered.titleId)}" class="prose">${rendered.html}</article></div>
    <nav class="page-links" aria-label="Adjacent documentation">${pagination(previous, "Previous")}${pagination(next, "Next")}</nav>`,
    { id: article.id, standalone, sourceUrl },
  );
}
