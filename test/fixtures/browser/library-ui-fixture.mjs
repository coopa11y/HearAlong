import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createSyntheticPlayback } from "./synthetic-playback-fixture.mjs";
import { createSettingsFixture, fixturePlaybackPreferences } from "./settings-ui-fixture.mjs";
import { fixturePreparationOutcome, fixturePreparationRetry } from "./preparation-ui-fixture.mjs";
import { createActivityFixture } from "./activity-ui-fixture.mjs";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 4175);
const webRoot = path.resolve(process.argv[2] ?? "apps/web/dist");
const ownerMode = process.env.HEARALONG_FIXTURE_OWNER_MODE === "1";
const activityFixture = createActivityFixture(json);

const tracks = {
  english: [{ index: 1, label: "English 5.1", language: "en", languageLabel: "English", audioDescription: false }],
  ad: [{ index: 2, label: "English Audio Description", language: "en", languageLabel: "English", audioDescription: true },
    ...(ownerMode ? [{ index: 4, label: "Fixture commentary", language: "en", languageLabel: "English", audioDescription: false }] : [])],
  spanish: [{ index: 3, label: "Spanish", language: "es", languageLabel: "Spanish", audioDescription: false }],
};

const items = [
  movie("prairie-signal", "Prairie Signal", tracks.ad, "ready"),
  movie("quiet-harbor", "Quiet Harbor", [], "missing"),
  { ...movie("northern-line", "Northern Line", tracks.spanish, "ready"), primaryTracks: [...tracks.english, ...tracks.spanish] },
  movie("open-sky", "Open Sky", tracks.ad, "ready"),
  episode({ id: "cedar-valley-1", title: "A New Trail", seriesName: "Cedar Valley", seasonNumber: 1, episodeNumber: 1, companionTracks: tracks.ad }),
  episode({ id: "cedar-valley-2", title: "Crossing Paths", seriesName: "Cedar Valley", seasonNumber: 1, episodeNumber: 2, companionTracks: tracks.ad }),
  episode({ id: "cedar-valley-3", title: "The Long Way Home", seriesName: "Cedar Valley", seasonNumber: 2, episodeNumber: 1, companionTracks: [] }),
  episode({ id: "second-wind-1", title: "First Light", seriesName: "Second Wind", seasonNumber: 1, episodeNumber: 1, companionTracks: tracks.spanish }),
];

function movie(id, title, companionTracks, companionStatus) {
  return { id: `emby:${id}`, provider: "emby", mediaType: "movie", title, seriesName: null, seasonNumber: null, episodeNumber: null,
    primaryTracks: tracks.english, companionTracks, companionStatus };
}

function episode({ id, title, seriesName, seasonNumber, episodeNumber, companionTracks }) {
  return { id: `emby:${id}`, provider: "emby", mediaType: "episode", title, seriesId: seriesName, seriesName, seasonNumber, episodeNumber,
    primaryTracks: tracks.english, companionTracks, companionStatus: companionTracks.length ? "ready" : "missing" };
}

function json(response, value, statusCode = 200) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length, "Cache-Control": "no-store" });
  response.end(body);
}

function library(url) {
  const requestedLanguage = url.searchParams.get("primaryLanguage") ?? setupStatus.draft.playback.primaryLanguage;
  const primaryLanguage = ({ eng: "en", spa: "es" })[requestedLanguage] ?? requestedLanguage;
  const mediaType = url.searchParams.get("mediaType") ?? "all";
  const companion = url.searchParams.get("companion") ?? "any";
  const trackType = url.searchParams.get("trackType");
  const search = (url.searchParams.get("search") ?? "").toLocaleLowerCase();
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
  const limit = Math.max(1, Math.min(250, Number(process.env.HEARALONG_FIXTURE_LIBRARY_PAGE_SIZE ?? url.searchParams.get("limit") ?? 100) || 100));
  const filtered = items.filter((item) => {
    if (primaryLanguage !== "*" && !item.primaryTracks.some(track => track.language === primaryLanguage)) return false;
    if (mediaType === "movie" && item.mediaType !== "movie") return false;
    if (mediaType === "series" && item.mediaType !== "episode") return false;
    if (companion === "missing" && item.companionStatus !== "missing") return false;
    if (companion !== "missing" && (trackType || companion !== "any") && !item.companionTracks.some(track =>
      (companion === "any" || track.language === companion) &&
      (!trackType || track.audioDescription === (trackType === "description")))) return false;
    return !search || `${item.title} ${item.seriesName ?? ""}`.toLocaleLowerCase().includes(search);
  });
  return {
    items: filtered.slice(offset, offset + limit),
    total: filtered.length,
    mediaTypeCounts: {
      movies: filtered.filter((item) => item.mediaType === "movie").length,
      episodes: filtered.filter((item) => item.mediaType === "episode").length,
    },
    hasMore: offset + limit < filtered.length,
    primaryLanguage,
    contentTypes: [{ value: "movie", label: "Movies" }, { value: "series", label: "TV shows" }],
    primaryLanguages: [{ value: "en", label: "English" }, { value: "es", label: "Spanish" }],
    companionLanguages: [{ value: "en", label: "English" }, { value: "es", label: "Spanish" }],
    scanning: false,
    lastScanAt: "2026-11-23T18:00:00.000Z",
  };
}

function artwork(response, seed) {
  const hue = [...seed].reduce((value, character) => value + character.charCodeAt(0), 0) % 360;
  const letter = seed.replace(/^emby:/, "").slice(0, 1).toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 300"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl(${hue} 55% 35%)"/><stop offset="1" stop-color="hsl(${(hue + 65) % 360} 45% 12%)"/></linearGradient></defs><rect width="480" height="300" fill="url(#g)"/><circle cx="390" cy="55" r="130" fill="white" opacity=".08"/><path d="M0 260L190 90l95 90 70-70 125 125v65H0z" fill="white" opacity=".12"/><text x="32" y="250" fill="white" opacity=".82" font-family="system-ui,sans-serif" font-size="112" font-weight="800">${letter}</text></svg>`;
  response.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=3600" });
  response.end(svg);
}

const initialSettings = process.env.HEARALONG_FIXTURE_INITIAL_SETTINGS === "1";
const fixtureClaim = process.env.HEARALONG_FIXTURE_CLAIM === "1";
const canFinishSetup = initialSettings && process.env.HEARALONG_FIXTURE_CAN_FINISH_SETUP === "1";
const passwordScreen = process.env.HEARALONG_FIXTURE_PASSWORD_SCREEN;
const setupStatus = {
  mode: initialSettings || fixtureClaim ? "setup" : "ready", locked: fixtureClaim || Boolean(passwordScreen),
  ownerPasswordConfigured: !fixtureClaim, currentStep: fixtureClaim ? "security" : initialSettings ? "emby" : "review",
  completedSteps: fixtureClaim ? [] : initialSettings && !canFinishSetup ? ["security"] : ["security", "emby", "access", "media", "companion-audio", "review"],
  ...(ownerMode && !passwordScreen ? { account: { id: "owner", username: "QA", role: "admin", owner: true } } : {}),
  ...(passwordScreen === "reset" ? { passwordResetRequired: true } : {}),
  draft: {
    ownerName: "QA", emby: { url: "", serverName: "QA", apiKeyConfigured: true },
    access: { userId: "qa", userName: "QA", allowAllDevices: true, allowedDevices: [] },
    mediaPaths: [], companionAudio: { source: "embedded", pathMappings: [], processingDevice: "cpu", minimumConfidence: .9 },
    arrIntegration: {
      enabled: false, sourcePolicy: "keep", retentionDays: 7,
      automaticRepair: false, companionCandidateLimit: 3,
      replaceUnhealthyPrimary: false,
    },
    playback: { nextEpisodeBehavior: "always", primaryLanguage: "eng" }, library: { refreshIntervalMinutes: 360 },
  },
};

const preparationStatus = {
  available: process.env.HEARALONG_FIXTURE_WORKER_OFFLINE !== "1",
  configuredPairs: 2,
  ready: 7,
  reviewRequired: 2,
  errors: 1,
  lastCycle: "2026-11-24T15:00:00.000Z",
  message: process.env.HEARALONG_FIXTURE_WORKER_OFFLINE === "1" ? "The preparation worker has not reported recently." : "2 items need preparation review.",
  issues: [
    { id: "a".repeat(64), title: "Prairie Signal", reason: "Timing confidence was too low.", attempts: 1, error: false, actionPending: false },
    { id: "b".repeat(64), title: "Cedar Valley S01E02", reason: "No matching release was found.", attempts: 3, error: true, actionPending: false },
  ],
};

const endingRules = preparationStatus.issues.map(({ id, title }) => ({
  id, title, rule: id.startsWith("a") ? { mode: "percentage", value: 92 } : null,
}));
let globalEndingPercentage = null;

const contentTypes = new Map([[".html", "text/html; charset=utf-8"], [".js", "text/javascript; charset=utf-8"], [".css", "text/css; charset=utf-8"], [".json", "application/json; charset=utf-8"], [".png", "image/png"], [".svg", "image/svg+xml"]]);

// Synthetic fixture only: keep it isolated from Emby, Arr, and real media.
const syntheticPlayback = process.env.HEARALONG_FIXTURE_PLAYBACK === "1";
const extendedPlayback = process.env.HEARALONG_FIXTURE_LONG_PLAYBACK === "1";
let libraryRequests = 0;
let failSearchOnce = process.env.HEARALONG_FIXTURE_FAIL_SEARCH_ONCE;
const fixturePlayback = createSyntheticPlayback({
  json, tracks, extended: extendedPlayback, failStream: ownerMode ? 4 : undefined,
  televisionTrackControl: !ownerMode || process.env.HEARALONG_FIXTURE_TV_AUDIO === "1",
});

async function fixtureEndingRoute(request, response, url) {
  if (url.pathname === "/api/setup/companion-audio/endings" && request.method === "GET")
    return json(response, { defaultPercentage: globalEndingPercentage, titles: endingRules });
  if (url.pathname.startsWith("/api/setup/companion-audio/endings/") && request.method === "PUT") {
    const title = endingRules.find(({ id }) => url.pathname.endsWith(`/${id}`));
    const isDefault = url.pathname.endsWith("/default");
    if (!title && !isDefault) return json(response, { error: "Unknown fixture title." }, 404);
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { rule } = JSON.parse(Buffer.concat(chunks).toString());
      if (isDefault) globalEndingPercentage = rule?.value ?? null;
      else title.rule = rule;
      return response.writeHead(204).end();
    } catch {
      return json(response, { error: "Expected a fixture ending rule." }, 400);
    }
  }
  return json(response, { error: "Unsupported fixture ending route." }, 404);
}

const settingsFixture = createSettingsFixture({ setupStatus, json });
let failMediaOptionsOnce = process.env.HEARALONG_FIXTURE_MEDIA_OPTIONS_FAIL_ONCE === "1";
let fixtureListener = { id: "fixture-listener", username: "Fixture listener", role: "listener", owner: false, enabled: true,
  embyUserId: "qa", embyDeviceId: null, needsRelink: false };

function firstRunFixture(request, response, url) {
  if (fixtureClaim && request.method === "POST" && url.pathname === "/api/setup/unlock") {
    setupStatus.locked = false;
    return json(response, setupStatus);
  }
  if (fixtureClaim && request.method === "POST" && url.pathname === "/api/setup/security" && !setupStatus.locked) {
    setupStatus.completedSteps = ["security"];
    setupStatus.currentStep = "emby";
    setupStatus.ownerPasswordConfigured = true;
    return json(response, setupStatus);
  }
  return false;
}

async function setupFixture(request, response, url) {
  if (process.env.HEARALONG_FIXTURE_MULTI_SERVER === "1" && url.pathname === "/api/setup/status"
    && await settingsFixture(request, response, url)) return;
  if (url.pathname === "/api/setup/status") return json(response, setupStatus);
  if (firstRunFixture(request, response, url) !== false) return;
  if (ownerMode && request.method === "DELETE" && url.pathname === "/api/admin/accounts/fixture-listener/grant") {
    fixtureListener = { ...fixtureListener, embyUserId: null, needsRelink: true };
    return json(response, fixtureListener);
  }
  if (ownerMode && url.pathname === "/api/admin/accounts") return json(response, [
    { id: "owner", username: "QA", role: "admin", owner: true, enabled: true },
    { id: "fixture-admin", username: "Fixture administrator", role: "admin", owner: false, enabled: false },
    fixtureListener,
  ]);
  if (url.pathname === "/api/setup/media-server/options") {
    if (failMediaOptionsOnce) {
      failMediaOptionsOnce = false;
      return json(response, { error: "Media server options are temporarily unavailable." }, 503);
    }
    return json(response, {
      serverName: "QA", users: [{ id: "qa", name: "QA" }], devices: [{ id: "fixture-tv", name: "Fixture TV" }],
      libraries: [{ name: "Fixture Movies", paths: ["/fixture/movies"] }],
    });
  }
  if (url.pathname === "/api/preferences/playback") return fixturePlaybackPreferences(request, response, setupStatus.draft.playback, json);
  if (url.pathname === "/api/setup/companion-audio/status") return json(response, preparationStatus);
  if (url.pathname.startsWith("/api/setup/companion-audio/retries/")) return fixturePreparationOutcome(url, response, json);
  if (url.pathname === "/api/account/history" && request.method === "GET") return json(response, []);
  if (url.pathname === "/api/account/history" && ["POST", "DELETE"].includes(request.method)) return response.writeHead(204).end();
  if (url.pathname === "/api/setup/companion-audio/endings" || url.pathname.startsWith("/api/setup/companion-audio/endings/"))
    return fixtureEndingRoute(request, response, url);
  if (request.method === "POST" && /^\/api\/setup\/companion-audio\/issues\/[a-f0-9]{64}\/retry$/.test(url.pathname)) {
    return fixturePreparationRetry(preparationStatus, url, response, json);
  }
  return false;
}

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? `${host}:${port}`}`);
  if (syntheticPlayback && await fixturePlayback(request, response, url)) return;
  if (activityFixture(request, response, url) !== false) return;
  if (await settingsFixture(request, response, url)) return;
  await setupFixture(request, response, url);
  if (response.writableEnded) return;
  const diagnosticFailure = process.env.HEARALONG_FIXTURE_DIAGNOSTICS_FAILURE === "1";
  if (url.pathname === "/api/health") return diagnosticFailure
    ? json(response, { status: "error", reason: "decoder-unavailable" }, 503) : json(response, { status: "ok" });
  if (syntheticPlayback && extendedPlayback && url.pathname === "/api/fixture/library") return json(response, { libraryRequests });
  if (url.pathname === "/api/library") {
    libraryRequests++;
    if (failSearchOnce && url.searchParams.get("search") === failSearchOnce) {
      failSearchOnce = undefined;
      return json(response, { error: "Library search is temporarily unavailable." }, 503);
    }
    return json(response, library(url));
  }
  if (url.pathname.startsWith("/api/library/artwork/")) return artwork(response, decodeURIComponent(url.pathname.slice("/api/library/artwork/".length)));
  if (url.pathname === "/api/session") return json(response, { state: "idle", sessionId: null, deviceName: null, availableSessions: [], nowPlaying: null,
    televisionAudio: { selectedIndex: null, streams: [] }, companionAudio: { available: false, reason: null, streamIndex: null, streamTitle: null, streams: [] }, checkedAt: new Date().toISOString() });
  if (url.pathname.startsWith("/api/")) return json(response, { error: `No fixture for ${request.method} ${url.pathname}` }, 404);

  const requested = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  let filePath = path.resolve(webRoot, requested);
  if (!filePath.startsWith(`${webRoot}${path.sep}`) && filePath !== path.join(webRoot, "index.html")) {
    response.writeHead(404).end();
    return;
  }
  try {
    if (!(await stat(filePath)).isFile()) throw new Error("not a file");
  } catch {
    filePath = path.join(webRoot, "index.html");
  }
  try {
    const body = await readFile(filePath);
    response.writeHead(200, { "Content-Type": contentTypes.get(path.extname(filePath)) ?? "application/octet-stream", "Content-Length": body.length });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(port, host, function () {
  process.stdout.write(`HEARALONG_UI_FIXTURE=http://${host}:${this.address().port}/#browse\n`);
});
