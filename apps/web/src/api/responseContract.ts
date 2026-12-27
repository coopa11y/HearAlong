type Row = Record<string, unknown>;

function record(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function option(value: unknown) {
  return record(value) && typeof value.label === "string" && typeof value.value === "string";
}

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function track(value: unknown) {
  return (
    record(value) &&
    typeof value.label === "string" &&
    typeof value.languageLabel === "string" &&
    (value.language === null || typeof value.language === "string") &&
    typeof value.audioDescription === "boolean"
  );
}

function libraryItem(value: unknown) {
  return (
    record(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    Array.isArray(value.primaryTracks) &&
    value.primaryTracks.every(track) &&
    Array.isArray(value.companionTracks) &&
    value.companionTracks.every(track)
  );
}

function validSession(value: Row) {
  return (
    ["ready", "idle", "unavailable", "error"].includes(String(value.state)) &&
    (value.sessionId === null || typeof value.sessionId === "string") &&
    Array.isArray(value.availableSessions) &&
    value.availableSessions.every(record) &&
    record(value.televisionAudio) &&
    Array.isArray(value.televisionAudio.streams) &&
    record(value.companionAudio) &&
    Array.isArray(value.companionAudio.streams) &&
    (value.nowPlaying === null ||
      (record(value.nowPlaying) &&
        Number.isFinite(value.nowPlaying.positionMs) &&
        typeof value.nowPlaying.paused === "boolean"))
  );
}

function validBrowse(value: unknown) {
  return (
    record(value) &&
    Array.isArray(value.items) &&
    value.items.every(libraryItem) &&
    Array.isArray(value.primaryLanguages) &&
    value.primaryLanguages.every(option) &&
    Array.isArray(value.companionLanguages) &&
    value.companionLanguages.every(option) &&
    Array.isArray(value.contentTypes) &&
    value.contentTypes.every(option) &&
    record(value.mediaTypeCounts) &&
    count(value.mediaTypeCounts.movies) &&
    count(value.mediaTypeCounts.episodes) &&
    count(value.total)
  );
}

// Validate the fields needed by the consumer. Unknown additive fields remain compatible.
export function matchesResponse(route: string, value: unknown) {
  if (route === "/api/library?limit=1") {
    const language = (row: unknown) => record(row) && typeof row.value === "string";
    return (
      record(value) &&
      typeof value.scanning === "boolean" &&
      Array.isArray(value.primaryLanguages) &&
      value.primaryLanguages.every(language) &&
      Array.isArray(value.companionLanguages) &&
      value.companionLanguages.every(language)
    );
  }
  switch (route.split("?")[0]) {
    case "/api/setup/library":
    case "/api/setup/status":
      return (
        record(value) &&
        typeof value.locked === "boolean" &&
        record(value.draft) &&
        record(value.draft.library) &&
        Number.isSafeInteger(value.draft.library.refreshIntervalMinutes)
      );
    case "/api/session":
      return record(value) && validSession(value);
    case "/api/library":
      return validBrowse(value);
    default:
      return true;
  }
}
