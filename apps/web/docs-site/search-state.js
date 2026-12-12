export function readSearchState(url, categories) {
  const category = url.searchParams.get("category") ?? "";
  return {
    query: (url.searchParams.get("q") ?? "").trim().slice(0, 120),
    category: categories.has(category) ? category : "",
  };
}

export function writeSearchState(source, { query, category }) {
  const url = new URL(source);
  for (const [key, value] of [["q", query], ["category", category]]) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  return url;
}
