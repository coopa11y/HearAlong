import { createArrSettingsFixture } from "./arr-settings-fixture.mjs";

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
      const { primaryLanguage, nextEpisodeBehavior, companionLanguage, companionTrackType } = JSON.parse(
        Buffer.concat(chunks).toString(),
      );
      if (typeof primaryLanguage === "string") preferences.primaryLanguage = primaryLanguage;
      if (["always", "ask", "stop"].includes(nextEpisodeBehavior))
        preferences.nextEpisodeBehavior = nextEpisodeBehavior;
      if (companionLanguage === "") delete preferences.companionLanguage;
      else if (typeof companionLanguage === "string") preferences.companionLanguage = companionLanguage;
      if (companionTrackType === "any") delete preferences.companionTrackType;
      else if (["description", "standard"].includes(companionTrackType))
        preferences.companionTrackType = companionTrackType;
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
      } catch {
        json(response, { error: "Expected plugin toggle." }, 400);
      }
      return true;
    }
  }
  return false;
}

export function createSettingsFixture({ setupStatus, json }) {
  if (multiServer) {
    setupStatus.mediaServers = fixtureMediaServers;
    setupStatus.draft.emby = { ...fixtureMediaServers[0], serverName: "Media Lab", apiKeyConfigured: true };
  }
  const plugins = [
    {
      capability: "preparation",
      name: "Companion Preparation",
      enabled: process.env.HEARALONG_FIXTURE_LARGE_QUEUE === "1",
      connection: "ready",
      pluginId: "hearalong.preparation",
      support: "official",
    },
    {
      capability: "arr",
      name: "Arr Automation",
      enabled: true,
      connection: "ready",
      pluginId: "test.arr",
      support: "community",
    },
  ];
  const pluginFixture = process.env.HEARALONG_FIXTURE_PLUGINS === "1";
  const arr = createArrSettingsFixture({ json, readBody, plugins });
  const handlers = {
    "/api/setup/library": async (request, response) => {
      const expected = `"library-${setupStatus.draft.library.refreshIntervalMinutes}"`;
      if (request.method !== "POST" || request.headers["if-match"] !== expected)
        return json(response, { code: "settings_changed", error: "Reload Settings and check Automatic refresh." }, 409);
      const { refreshIntervalMinutes } = await readBody(request);
      if (![0, 60, 360, 720, 1440].includes(refreshIntervalMinutes))
        return json(response, { code: "invalid_schedule", error: "Choose a valid library refresh schedule." }, 400);
      setupStatus.draft.library = { refreshIntervalMinutes };
      return json(response, setupStatus);
    },
    "/api/setup/finish": (request, response) => {
      if (request.method !== "POST" || setupStatus.mode !== "setup" || !setupStatus.completedSteps.includes("review")) {
        return json(response, { error: "Complete the fixture setup first." }, 409);
      }
      setupStatus.mode = "ready";
      setupStatus.currentStep = "review";
      return json(response, setupStatus);
    },
    "/api/setup/media-server/test": async (request, response) => {
      if (request.method !== "POST")
        return json(response, { error: "Method not handled by media-server fixture." }, 405);
      const { url, provider } = await readBody(request);
      const expected = { emby: "http://emby:8096", jellyfin: "http://jellyfin:8096", plex: "http://plex:32400" };
      if (!Object.hasOwn(expected, provider) || expected[provider] !== url) {
        return json(response, { error: "The test media server could not be reached." }, 400);
      }
      return json(response, { serverName: "Disposable media server", users: [], devices: [], libraries: [] });
    },
    "/api/setup/companion-audio": async (request, response) => {
      if (request.method === "POST") setupStatus.draft.companionAudio = await readBody(request);
      return json(response, setupStatus);
    },
    ...arr.handlers,
  };
  return async function settingsFixture(request, response, url) {
    if (setupStatus.account?.owner === false && url.pathname.startsWith("/api/setup/plugins")) {
      json(response, { error: "Only the HearAlong owner can manage plugins." }, 403);
      return true;
    }
    if (pluginFixture && (await handlePlugin(request, response, url, plugins, json))) return true;
    if (arr.cancelPendingEdit(request, response, url)) return true;
    if (multiServer && request.method === "GET" && url.pathname === "/api/setup/status") {
      const selected =
        fixtureMediaServers.find(row => row.id === url.searchParams.get("server")) ?? fixtureMediaServers[0];
      json(response, {
        ...setupStatus,
        draft: {
          ...setupStatus.draft,
          emby: {
            url: selected.url,
            provider: selected.provider,
            serverName: selected.name,
            apiKeyConfigured: true,
          },
        },
      });
      return true;
    }
    if (multiServer && request.method === "POST" && url.pathname === "/api/setup/media-server") {
      const selected = fixtureMediaServers.find(row => row.id === (url.searchParams.get("server") ?? "default"));
      const body = await readBody(request);
      if (process.env.HEARALONG_FIXTURE_VERIFY_IDENTITY === "1" && selected && !body.replacementConfirmation) {
        json(
          response,
          {
            error:
              "No verified server ID is saved for this connection. HearAlong cannot tell whether this is the same server. Replacing this connection removes listener access and resets the playback profile, devices and saved folder mappings for this server.",
            replacementConfirmation: "fixture-only",
          },
          409,
        );
      } else if (!selected || body.url !== selected.url || body.provider !== selected.provider || body.add) {
        json(
          response,
          { error: "The fixture only supports saving an existing connection without changing its address." },
          400,
        );
      } else {
        json(response, {
          status: {
            ...setupStatus,
            draft: { ...setupStatus.draft, emby: { ...selected, serverName: selected.name, apiKeyConfigured: true } },
          },
          connection: { serverName: selected.name, users: [], devices: [], libraries: [] },
        });
      }
      return true;
    }
    if (!Object.hasOwn(handlers, url.pathname)) return false;
    try {
      await handlers[url.pathname](request, response, url);
    } catch {
      json(response, { error: "Could not read the fixture form." }, 400);
    }
    return true;
  };
}
