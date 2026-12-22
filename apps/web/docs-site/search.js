import { counted, errors } from "./messages.js";
import { rememberSearch, previousSearch, readSearchState, writeSearchState } from "./search-state.js";
import { connectSuggestions } from "./search-suggestions.js";

const input = document.getElementById("doc-search");
const form = input.form;
form.hidden = false;
const back = document.getElementById("back-to-results");
const scope = document.getElementById("doc-category");
const categories = new Map(Array.from(scope.options, option => [option.value, option.text]));
const section = document.getElementById("search-results");
const resultsHeading = document.getElementById("results-heading");
const skipResults = document.getElementById("skip-search-results");
const searchAll = document.getElementById("search-all-docs");
const browse = document.getElementById("browse-guides");
const browseHeading = document.getElementById("browse-heading");
const browseCategories = browse?.querySelectorAll("[data-doc-category]");
const items = document.getElementById("results-list");
const status = document.getElementById("search-status");
let search;
let timer;
let epoch = 0;

function focusArticleAnchor() {
  if (!location.hash) return;
  let id;
  try {
    id = decodeURIComponent(location.hash.slice(1));
  } catch {
    return;
  }
  const heading = document.getElementById(id);
  if (!heading?.matches(".reader :is(h1, h2, h3, h4, h5, h6)")) return;
  heading.tabIndex = -1;
  heading.focus();
}

const suggestions = connectSuggestions(input, document.getElementById("doc-suggestions"), href => {
  rememberSearch({ query: input.value, category: scope.value });
  const target = new URL(href, location.href);
  if (target.href === location.href) focusArticleAnchor();
  else location.assign(target);
});

function loadSearch() {
  search ??= Promise.all([
    import("./minisearch.js"),
    import("./search-ranking.js"),
    fetch(new URL("./search-index.json", import.meta.url)).then(response => {
      if (!response.ok) throw new Error("Search index unavailable.");
      return response.json();
    }),
  ])
    .then(([engine, ranking, rows]) => ranking.createDocSearch(rows, engine.default))
    .catch(error => {
      search = undefined;
      throw error;
    });
  return search;
}

function renderResults(results, category) {
  const children = results.map(row => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    const summary = document.createElement("div");
    link.href = row.href;
    link.textContent = row.heading || row.title;
    if (row.heading || row.group) {
      const guide = document.createElement("small");
      guide.textContent = [row.heading ? row.title : "", row.group].filter(Boolean).join(" · ");
      summary.append(guide);
    }
    const snippet = document.createElement("span");
    snippet.textContent = row.excerpt;
    summary.append(snippet);
    item.append(link, summary);
    return item;
  });
  items.replaceChildren(...children);
  section.hidden = false;
  browse.hidden = true;
  const label = categories.get(category);
  resultsHeading.textContent = category ? `Search results in ${label}` : "Search results";
  searchAll.hidden = !category || results.length !== 0;
  skipResults.hidden = false;
}

function showResults({ results, approximate }, category) {
  if (section) renderResults(results, category);
  suggestions.replaceOptions(
    results.slice(0, 5).map(row => ({
      value: row.href,
      label: row.heading || row.title,
      detail: row.heading ? row.title : row.group,
    })),
  );
  const label = categories.get(category);
  const count = results.length;
  const place = category ? ` in ${label}` : "";
  const feedback = count
    ? `${counted(count, "guide")} found${place}.`
    : category
      ? `No guides found${place}. Try searching all docs.`
      : "No guides found. Try a different search.";
  status.textContent = `${approximate ? "Showing close matches. " : ""}${feedback}`;
}

function showBrowse(category, feedback = "") {
  suggestions.replaceOptions([]);
  if (section) {
    section.hidden = skipResults.hidden = true;
    browse.hidden = false;
    browseHeading.textContent = category ? `Browse ${categories.get(category)}` : "Browse all documentation";
    for (const group of browseCategories) group.hidden = Boolean(category && group.dataset.docCategory !== category);
  }
  status.textContent = feedback;
}

async function refresh({ push = false, focusResults = false } = {}) {
  const request = ++epoch;
  const query = input.value.trim().slice(0, 120);
  const category = scope.value;
  if (section) {
    rememberSearch({ query, category });
    const url = writeSearchState(location.href, { query, category });
    if (url.href !== location.href) history[push ? "pushState" : "replaceState"](history.state, "", url);
  }
  if (!query) {
    showBrowse(category, category ? `Browsing ${categories.get(category)}.` : "");
    return;
  }
  try {
    const find = await loadSearch();
    if (request !== epoch) return;
    showResults(find(query, category, { prefix: true }), category);
    if (
      focusResults &&
      (form.contains(document.activeElement) ||
        document.activeElement === document.body ||
        document.activeElement === resultsHeading)
    ) {
      suggestions.dismiss();
      resultsHeading.focus();
      resultsHeading.scrollIntoView({ block: "start" });
    }
  } catch {
    if (request !== epoch) return;
    showBrowse(category, errors.wiki);
  }
}

function restoreFromUrl() {
  const { query, category } = readSearchState(new URL(location.href), categories, previousSearch());
  input.value = query;
  scope.value = category;
  clearTimeout(timer);
  void refresh({ focusResults: location.hash === "#results-heading" });
}

if (section) {
  restoreFromUrl();
  window.addEventListener("popstate", restoreFromUrl);
} else {
  const saved = readSearchState(new URL(location.href), categories, previousSearch());
  scope.value = saved.category;
  back.hidden = !saved.query;
  focusArticleAnchor();
  window.addEventListener("hashchange", focusArticleAnchor);
}
input.addEventListener("input", event => {
  ++epoch;
  clearTimeout(timer);
  if (!event.isComposing) timer = setTimeout(refresh, 180);
});
form.addEventListener("submit", event => {
  event.preventDefault();
  clearTimeout(timer);
  if (!section) {
    if (!rememberSearch({ query: input.value, category: scope.value })) {
      status.classList.remove("sr-only");
      status.textContent = "This tab cannot save a search. Open Documentation and search there.";
      return;
    }
    const destination = writeSearchState(form.action, { category: scope.value });
    destination.hash = "#results-heading";
    location.assign(destination);
    return;
  }
  void refresh({ push: true, focusResults: true });
});
scope.addEventListener("change", () => {
  clearTimeout(timer);
  suggestions.replaceOptions([]);
  void refresh({ push: true });
});
skipResults?.addEventListener("click", () => {
  clearTimeout(timer);
  void refresh({ focusResults: true });
});
searchAll?.addEventListener("click", () => {
  clearTimeout(timer);
  scope.value = "";
  scope.focus();
  void refresh({ push: true });
});
