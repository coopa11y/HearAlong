import { randomUUID } from "node:crypto";
import { scheduleFixture } from "./schedule-ui-fixture.mjs";

const profiles = [
  { role: "primary_radarr", endpoint: "http://radarr:7878", libraryRoot: "/movies" },
  { role: "ad_radarr", endpoint: "http://radarr-companion:7878", libraryRoot: "/movies" },
  { role: "primary_sonarr", endpoint: "http://sonarr:8989", libraryRoot: "/series" },
  { role: "ad_sonarr", endpoint: "http://sonarr-companion:8989", libraryRoot: "/series" },
];

const secondMediaServer = "a1000000-1000-4000-8000-100000000001";
const multiServer = process.env.HEARALONG_FIXTURE_MULTI_SERVER === "1";
const fixtureMediaServers = [
  { id: "default", name: "Media Lab", provider: "emby", url: "http://emby:8096", ready: true },
  { id: secondMediaServer, name: "Media Lab", provider: "jellyfin", url: "http://jellyfin:8096", ready: true },
];

async function readBody(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 8192) throw new Error("Fixture form is too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function fixturePlaybackPreferences(request, response, preferences, json) {
  if (request.method === "POST") {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { primaryLanguage, nextEpisodeBehavior, companionLanguage, companionTrackType } = JSON.parse(Buffer.concat(chunks).toString());
      if (typeof primaryLanguage === "string") preferences.primaryLanguage = primaryLanguage;
      if (["always", "ask", "stop"].includes(nextEpisodeBehavior)) preferences.nextEpisodeBehavior = nextEpisodeBehavior;
      if (companionLanguage === "") delete preferences.companionLanguage;
      else if (typeof companionLanguage === "string") preferences.companionLanguage = companionLanguage;
      if (companionTrackType === "any") delete preferences.companionTrackType;
      else if (["description", "standard"].includes(companionTrackType)) preferences.companionTrackType = companionTrackType;
    } catch {
      return json(response, { error: "Expected fixture playback preferences." }, 400);
    }
  }
  return json(response, preferences);
}

async function handlePlugin(request, response, url, plugins, json) {
  if (url.pathname.startsWith("/api/setup/plugins")) {
    if (request.method === "GET" && url.pathname === "/api/setup/plugins") {
      json(response, { managed: true, policyAvailable: true, plugins });
      return true;
    }
    const plugin = plugins.find(row => url.pathname === `/api/setup/plugins/${row.capability}`);
    if (request.method === "PUT" && plugin) {
      try {
        const { enabled } = await readBody(request);
        if (typeof enabled !== "boolean") throw Error("Use a plugin toggle.");
        plugin.enabled = enabled;
        json(response, { managed: true, policyAvailable: true, plugins });
      } catch { json(response, { error: "Expected plugin toggle." }, 400); }
      return true;
    }
  }
  return false;
}

function syncHandlers(json, currentConnections, plugins) {
  let sync = { options: {}, revision: null };
  const issues = Array.from({ length: process.env.HEARALONG_FIXTURE_LARGE_QUEUE === "1" ? 53 : 1 }, (_, index) =>
    ({ title: index ? "Example series " + (index + 1) : "Example series", externalId: 31 + index, reason: "monitor" }));
  return {
    "/api/setup/companion-sync/issues": (request, response, url) => {
      const offset = Number(url.searchParams.get("offset"));
      return json(response, issues.slice(offset, offset + 10));
    },
    "/api/setup/companion-sync": async (request, response) => {
      if (request.method === "PUT") {
        const update = await readBody(request);
        if (update.expectedRevision !== sync.revision) return json(response, { error: "Changes in another tab." }, 409);
        sync = { options: update.options, revision: randomUUID() };
        return json(response, sync);
      }
      const pairs = {};
      for (const kind of ["radarr", "sonarr"]) {
        if (![`primary_${kind}`, `ad_${kind}`].every(role => currentConnections().some(row => row.role === role))) continue;
        const movies = kind === "radarr";
        pairs[kind] = {
          pin: (movies ? "a" : "b").repeat(64),
          profiles: [{ id: movies ? 7 : 8, name: movies ? "Companion movies" : "Companion series" }],
          state: sync.options[kind] ? "running" : movies ? "ready" : "review", checkedAt: Math.floor(Date.now() / 1000),
          added: 0, updated: 0, skipped: 0, failed: movies ? 0 : issues.length, issueRevision: "c".repeat(64),
          issues: movies ? [] : issues.slice(0, 10),
        };
      }
      const enabled = plugins.some(plugin => plugin.capability === "arr" && plugin.enabled);
      return json(response, { enabled, ...sync, pairs: enabled ? pairs : {} });
    },
  };
}

export function createSettingsFixture({ setupStatus, json }) {
  if (multiServer) {
    setupStatus.mediaServers = fixtureMediaServers;
    setupStatus.draft.emby = { ...fixtureMediaServers[0], serverName: "Media Lab", apiKeyConfigured: true };
  }
  const seed = JSON.parse(process.env.HEARALONG_FIXTURE_ARR_SEED ?? "null");
  let options = seed?.options ?? { ongoing: false, backfill: false };
  let connections = seed?.connections ?? profiles;
  let lastResult = seed?.lastResult ?? null;
  let pending = null;
  let lastDiscarded;
  let requested = false;
  const plugins = [
    { capability: "preparation", name: "Companion Preparation", enabled: false, connection: "ready", pluginId: "hearalong.preparation", support: "official" },
    { capability: "arr", name: "Arr Automation", enabled: true, connection: "ready", pluginId: "test.arr", support: "community" },
  ];
  const pluginFixture = process.env.HEARALONG_FIXTURE_PLUGINS === "1";
  const handlers = {
    "/api/setup/finish": (request, response) => {
      if (request.method !== "POST" || setupStatus.mode !== "setup" || !setupStatus.completedSteps.includes("review")) {
        return json(response, { error: "Complete the fixture setup first." }, 409);
      }
      setupStatus.mode = "ready";
      setupStatus.currentStep = "review";
      return json(response, setupStatus);
    },
    "/api/setup/media-server/test": async (request, response) => {
      if (request.method !== "POST") return json(response, { error: "Method not handled by media-server fixture." }, 405);
      const { url, provider } = await readBody(request);
      const expected = { emby: "http://emby:8096", jellyfin: "http://jellyfin:8096", plex: "http://plex:32400" };
      if (!Object.hasOwn(expected, provider) || expected[provider] !== url) {
        return json(response, { error: "The test media server could not be reached." }, 400);
      }
      return json(response, { serverName: "Disposable media server", users: [], devices: [], libraries: [] });
    },
    "/api/setup/arr-connections/test": async (request, response) => {
      if (request.method !== "POST") return json(response, { error: "Method not handled by Arr fixture." }, 405);
      const { kind, roles } = await readBody(request);
      const pair = [`primary_${kind}`, `ad_${kind}`];
      if (!["radarr", "sonarr"].includes(kind) || Object.keys(roles ?? {}).length !== 2 || !pair.every(role => roles[role]?.endpoint)) {
        return json(response, { error: "Provide one complete Arr pair." }, 400);
      }
      return json(response, { results: pair.map(role => ({
        role, status: roles[role].libraryRoot === "/fixture-rejected" ? "configuration" : "passed",
      })) });
    },
    "/api/setup/companion-search": async (request, response) => {
      const enabled = process.env.HEARALONG_FIXTURE_SEARCH === "1";
      if (request.method === "GET") return json(response, { enabled, accepting: enabled && !requested,
        requests: requested ? [{ identity: "tmdb:42", phase: "waiting-import" }]
          : enabled && process.env.HEARALONG_FIXTURE_LARGE_QUEUE === "1" ? [{ identity: "tmdb:42", phase: "unsent" }] : [] });
      const body = await readBody(request);
      if (!enabled || requested || body.identity !== "tmdb:42" || body.confirmed !== true) return json(response, { error: "Search not accepted." }, 409);
      requested = true;
      return json(response, { queued: true }, 202);
    },
    "/api/setup/arr-connections": async (request, response) => {
      const outcome = process.env.HEARALONG_FIXTURE_ARR_RESULT ?? "applied";
      const editable = outcome !== "offline";
      if (request.method === "GET") {
        if (pending && Date.now() >= pending.readyAt) {
          if (outcome === "expired") lastDiscarded = { revision: pending.revision, result: "expired" };
          else {
            if (outcome === "applied") connections = pending.connections;
            lastResult = { revision: pending.revision, result: outcome };
          }
          pending = null;
        }
        return json(response, { editable, canTest: editable, connections, lastResult, pendingRevision: pending?.revision ?? null,
          pendingStage: pending ? Date.now() < pending.claimedAt ? "staged" : "claimed" : undefined, lastDiscarded });
      }
      if (request.method !== "PUT") return json(response, { error: "Method not handled by Arr fixture." }, 405);
      if (!editable || pending) return json(response, { error: "Arr controller is offline or busy." }, 409);
      const { roles, kind, expectedRevision } = await readBody(request);
      if (expectedRevision !== (lastResult?.revision ?? null)) return json(response, { error: "Arr settings changed in another tab." }, 409);
      pending = { revision: randomUUID(), claimedAt: Date.now() + 2_500, readyAt: Date.now() + 6_000,
        connections: [...connections.filter(row => !row.role.endsWith(`_${kind}`)),
          ...Object.entries(roles).map(([role, { endpoint, libraryRoot }]) => ({ role, endpoint, libraryRoot }))] };
      return json(response, { revision: pending.revision }, 202);
    },
    "/api/setup/companion-audio": async (request, response) => {
      if (request.method === "POST") setupStatus.draft.companionAudio = await readBody(request);
      return json(response, setupStatus);
    },
    "/api/setup/companion-audio/endings": (_request, response) => json(response, {
      defaultPercentage: 92,
      titles: [{ id: "fixture-ending-title", title: "Fixture film", rule: { mode: "timestamp", value: 6120 } }],
    }),
    ...syncHandlers(json, () => connections, plugins),
    "/api/setup/search-schedule": scheduleFixture({ json, readBody, current: () => ({ connections, plugins, inventory: options }) }),
    "/api/setup/companion-inventory": async (request, response) => {
      if (request.method === "PUT") {
        options = await readBody(request);
        return json(response, options);
      }
      return json(response, { configured: true, available: true, options, next: null,
        findings: [{ identity: "tmdb:42", state: "missing", label: "Prairie Signal (2026)" }] });
    },
  };
  return async function settingsFixture(request, response, url) {
    if (setupStatus.account?.owner === false && url.pathname.startsWith("/api/setup/plugins")) {
      json(response, { error: "Only the HearAlong owner can manage plugins." }, 403);
      return true;
    }
    if (pluginFixture && await handlePlugin(request, response, url, plugins, json)) return true;
    if (request.method === "DELETE" && url.pathname.startsWith("/api/setup/arr-connections/")) {
      if (!pending || Date.now() >= pending.claimedAt || !url.pathname.endsWith("/" + pending.revision)) json(response, { error: "Edit already claimed." }, 409);
      else {
        lastDiscarded = { revision: pending.revision, result: "cancelled" };
        pending = null;
        response.writeHead(204).end();
      }
      return true;
    }
    if (multiServer && request.method === "GET" && url.pathname === "/api/setup/status") {
      const selected = fixtureMediaServers.find(row => row.id === url.searchParams.get("server")) ?? fixtureMediaServers[0];
      json(response, { ...setupStatus, draft: { ...setupStatus.draft, emby: {
        url: selected.url, provider: selected.provider, serverName: selected.name, apiKeyConfigured: true,
      } } });
      return true;
    }
    if (multiServer && request.method === "POST" && url.pathname === "/api/setup/media-server") {
      const selected = fixtureMediaServers.find(row => row.id === (url.searchParams.get("server") ?? "default"));
      const body = await readBody(request);
      if (!selected || body.url !== selected.url || body.provider !== selected.provider || body.add) {
        json(response, { error: "The fixture only supports saving an existing connection without changing its address." }, 400);
      } else {
        json(response, { status: { ...setupStatus, draft: { ...setupStatus.draft,
          emby: { ...selected, serverName: selected.name, apiKeyConfigured: true },
        } }, connection: { serverName: selected.name, users: [], devices: [], libraries: [] } });
      }
      return true;
    }
    if (!Object.hasOwn(handlers, url.pathname)) return false;
    try { await handlers[url.pathname](request, response, url); }
    catch { json(response, { error: "Could not read the fixture form." }, 400); }
    return true;
  };
}
