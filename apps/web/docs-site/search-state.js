const key = "hearalong.wiki.search.v1";

// The static Wiki also runs on hosts with no API or account. Only public
// category names belong in URLs. The query lives in this browsing session.
export function readSearchState(url, categories, stored = null) {
  const category = url.searchParams.get("category") ?? stored?.category ?? "";
  return {
    query: typeof stored?.query === "string" ? stored.query.trim().slice(0, 120) : "",
    category: categories.has(category) ? category : "",
  };
}

export function writeSearchState(source, { category }) {
  const url = new URL(source);
  url.searchParams.delete("q");
  if (category) url.searchParams.set("category", category);
  else url.searchParams.delete("category");
  return url;
}

export function rememberSearch(state) {
  try {
    sessionStorage.setItem(key, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function previousSearch() {
  try {
    return JSON.parse(sessionStorage.getItem(key));
  } catch {
    return null;
  }
}
