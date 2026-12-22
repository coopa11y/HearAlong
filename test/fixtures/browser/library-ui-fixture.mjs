import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createSyntheticPlayback } from "./synthetic-playback-fixture.mjs";
import { createSettingsFixture, fixturePlaybackPreferences } from "./settings-ui-fixture.mjs";
import {
  preparationStatus,
  preparationPage,
  fixturePreparationOutcome,
  fixturePreparationRetry,
} from "./preparation-ui-fixture.mjs";
import { createActivityFixture } from "./activity-ui-fixture.mjs";
import { createCatalogFixture } from "./library-catalog-fixture.mjs";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 4175);
const webRoot = path.resolve(process.argv[2] ?? "apps/web/dist");
const adminMode = process.env.HEARALONG_FIXTURE_ADMIN_MODE === "1";
const ownerMode = !adminMode && process.env.HEARALONG_FIXTURE_OWNER_MODE === "1";
const activityFixture = createActivityFixture(json);

function json(response, value, statusCode = 200) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  response.end(body);
}

const initialSettings = process.env.HEARALONG_FIXTURE_INITIAL_SETTINGS === "1";
const fixtureClaim = process.env.HEARALONG_FIXTURE_CLAIM === "1";
const canFinishSetup = initialSettings && process.env.HEARALONG_FIXTURE_CAN_FINISH_SETUP === "1";
const passwordScreen = process.env.HEARALONG_FIXTURE_PASSWORD_SCREEN;
const setupStatus = {
  mode: initialSettings || fixtureClaim ? "setup" : "ready",
  locked: fixtureClaim || Boolean(passwordScreen),
  ownerPasswordConfigured: !fixtureClaim,
  currentStep: fixtureClaim ? "security" : initialSettings ? "emby" : "review",
  completedSteps: fixtureClaim
    ? []
    : initialSettings && !canFinishSetup
      ? ["security"]
      : ["security", "emby", "access", "media", "companion-audio", "review"],
  ...(ownerMode && !passwordScreen ? { account: { id: "owner", username: "QA", role: "admin", owner: true } } : {}),
  ...(adminMode && !passwordScreen
    ? { account: { id: "fixture-admin", username: "Fixture administrator", role: "admin", owner: false } }
    : {}),
  ...(passwordScreen === "reset" ? { passwordResetRequired: true } : {}),
  draft: {
    ownerName: "QA",
    emby: { url: "", serverName: "QA", apiKeyConfigured: true },
    access: { userId: "qa", userName: "QA", allowAllDevices: true, allowedDevices: [] },
    mediaPaths: [],
    companionAudio: { source: "embedded", pathMappings: [], processingDevice: "cpu", minimumConfidence: 0.9 },
    arrIntegration: {
      enabled: false,
      sourcePolicy: "keep",
      retentionDays: 7,
      automaticRepair: false,
      companionCandidateLimit: 3,
      replaceUnhealthyPrimary: false,
    },
    playback: { nextEpisodeBehavior: "always", primaryLanguage: "eng" },
    library: { refreshIntervalMinutes: 360 },
  },
};

const endingRules = preparationStatus.issues.map(({ id, title }) => ({
  id,
  title,
  rule: id.startsWith("a") ? { mode: "percentage", value: 92 } : null,
}));
let globalEndingPercentage = null;

const contentTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
]);

// Synthetic fixture only: keep it isolated from Emby, Arr, and real media.
const syntheticPlayback = process.env.HEARALONG_FIXTURE_PLAYBACK === "1";
const extendedPlayback = process.env.HEARALONG_FIXTURE_LONG_PLAYBACK === "1";
const catalog = createCatalogFixture({
  ownerMode,
  setupStatus,
  json,
  trackRequests: syntheticPlayback && extendedPlayback,
});
const fixturePlayback = createSyntheticPlayback({
  json,
  tracks: catalog.tracks,
  extended: extendedPlayback,
  failStream: ownerMode ? 4 : undefined,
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
let fixtureListener = {
  id: "fixture-listener",
  username: "Fixture listener",
  role: "listener",
  owner: false,
  enabled: true,
  embyUserId: "qa",
  embyDeviceId: null,
  needsRelink: false,
};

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
  if (
    process.env.HEARALONG_FIXTURE_MULTI_SERVER === "1" &&
    url.pathname === "/api/setup/status" &&
    (await settingsFixture(request, response, url))
  )
    return;
  if (url.pathname === "/api/setup/status") return json(response, setupStatus);
  if (firstRunFixture(request, response, url) !== false) return;
  if (ownerMode && request.method === "DELETE" && url.pathname === "/api/admin/accounts/fixture-listener/grant") {
    fixtureListener = { ...fixtureListener, embyUserId: null, needsRelink: true };
    return json(response, fixtureListener);
  }
  if ((ownerMode || adminMode) && url.pathname === "/api/admin/accounts")
    return json(response, [
      { id: "owner", username: "QA", role: "admin", owner: true, enabled: true },
      { id: "fixture-admin", username: "Fixture administrator", role: "admin", owner: false, enabled: adminMode },
      fixtureListener,
    ]);
  if (url.pathname === "/api/setup/media-server/options") {
    if (failMediaOptionsOnce) {
      failMediaOptionsOnce = false;
      return json(response, { error: "Media server options are temporarily unavailable." }, 503);
    }
    return json(response, {
      serverName: "QA",
      users: [{ id: "qa", name: "QA" }],
      devices: [{ id: "fixture-tv", name: "Fixture TV" }],
      libraries: [{ name: "Fixture Movies", paths: ["/fixture/movies"] }],
    });
  }
  if (url.pathname === "/api/preferences/playback")
    return fixturePlaybackPreferences(request, response, setupStatus.draft.playback, json);
  if (url.pathname === "/api/setup/companion-audio/status") return json(response, preparationPage(url));
  if (url.pathname.startsWith("/api/setup/companion-audio/retries/"))
    return fixturePreparationOutcome(url, response, json);
  if (url.pathname === "/api/account/history" && request.method === "GET") return json(response, []);
  if (url.pathname === "/api/account/history" && ["POST", "DELETE"].includes(request.method))
    return response.writeHead(204).end();
  if (
    url.pathname === "/api/setup/companion-audio/endings" ||
    url.pathname.startsWith("/api/setup/companion-audio/endings/")
  )
    return fixtureEndingRoute(request, response, url);
  if (request.method === "POST" && /^\/api\/setup\/companion-audio\/issues\/[a-f0-9]{64}\/retry$/.test(url.pathname)) {
    return fixturePreparationRetry(preparationStatus, url, response, json);
  }
  return false;
}

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? `${host}:${port}`}`);
  if (syntheticPlayback && (await fixturePlayback(request, response, url))) return;
  if (activityFixture(request, response, url) !== false) return;
  if (await settingsFixture(request, response, url)) return;
  await setupFixture(request, response, url);
  if (response.writableEnded) return;
  const diagnosticFailure = process.env.HEARALONG_FIXTURE_DIAGNOSTICS_FAILURE === "1";
  if (url.pathname === "/api/health")
    return diagnosticFailure
      ? json(response, { status: "error", reason: "decoder-unavailable" }, 503)
      : json(response, { status: "ok" });
  if (catalog.handle(response, url) !== false) return;
  if (url.pathname === "/api/session")
    return json(response, {
      state: "idle",
      sessionId: null,
      deviceName: null,
      availableSessions: [],
      nowPlaying: null,
      televisionAudio: { selectedIndex: null, streams: [] },
      companionAudio: { available: false, reason: null, streamIndex: null, streamTitle: null, streams: [] },
      checkedAt: new Date().toISOString(),
    });
  if (url.pathname.startsWith("/api/"))
    return json(response, { error: `No fixture for ${request.method} ${url.pathname}` }, 404);

  await serveAsset(url, response);
}).listen(port, host, function () {
  process.stdout.write(`HEARALONG_UI_FIXTURE=http://${host}:${this.address().port}/#browse\n`);
});

async function serveAsset(url, response) {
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
    response.writeHead(200, {
      "Content-Type": contentTypes.get(path.extname(filePath)) ?? "application/octet-stream",
      "Content-Length": body.length,
    });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
}
