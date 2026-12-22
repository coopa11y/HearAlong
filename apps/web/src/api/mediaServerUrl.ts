export function selectedMediaServer(): string {
  return new URLSearchParams(window.location.search).get("server") ?? "default";
}

export function mediaServerStorageKey(key: string): string {
  const id = selectedMediaServer();
  return id === "default" ? key : `${key}:server:${id}`;
}

export function mediaServerApiUrl(input: string, selected = selectedMediaServer()): string {
  if (!input.startsWith("/api/") || selected === "default") return input;
  const url = new URL(input, window.location.origin);
  if (!url.searchParams.has("server")) url.searchParams.set("server", selected);
  return url.pathname + url.search + url.hash;
}

export function mediaServerPageUrl(id: string, settingsTab?: string): string {
  const url = new URL(window.location.href);
  // A notification can target a different server. An explicit switch supersedes that target.
  url.searchParams.delete("activityServer");
  if (id === "default") url.searchParams.delete("server");
  else url.searchParams.set("server", id);
  if (settingsTab) {
    url.searchParams.set("settingsTab", settingsTab);
    url.hash = "settings";
  }
  return url.pathname + url.search + url.hash;
}
