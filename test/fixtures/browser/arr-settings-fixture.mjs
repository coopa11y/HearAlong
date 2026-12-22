import { randomUUID } from "node:crypto";
import { scheduleFixture } from "./schedule-ui-fixture.mjs";

const profiles = [
  { role: "primary_radarr", endpoint: "http://radarr:7878", libraryRoot: "/movies" },
  { role: "ad_radarr", endpoint: "http://radarr-companion:7878", libraryRoot: "/movies" },
  { role: "primary_sonarr", endpoint: "http://sonarr:8989", libraryRoot: "/series" },
  { role: "ad_sonarr", endpoint: "http://sonarr-companion:8989", libraryRoot: "/series" },
];

function syncHandlers(json, currentConnections, plugins, readBody) {
  let sync = { options: {}, revision: null };
  const issues = Array.from({ length: process.env.HEARALONG_FIXTURE_LARGE_QUEUE === "1" ? 53 : 1 }, (_, index) => ({
    title: index ? "Example series " + (index + 1) : "Example series",
    externalId: 31 + index,
    reason: "monitor",
  }));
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
        if (![`primary_${kind}`, `ad_${kind}`].every(role => currentConnections().some(row => row.role === role)))
          continue;
        const movies = kind === "radarr";
        pairs[kind] = {
          pin: (movies ? "a" : "b").repeat(64),
          profiles: [{ id: movies ? 7 : 8, name: movies ? "Companion movies" : "Companion series" }],
          state: sync.options[kind] ? "running" : movies ? "ready" : "review",
          checkedAt: Math.floor(Date.now() / 1000),
          added: 0,
          updated: 0,
          skipped: 0,
          failed: movies ? 0 : issues.length,
          issueRevision: "c".repeat(64),
          issues: movies ? [] : issues.slice(0, 10),
        };
      }
      const enabled = plugins.some(plugin => plugin.capability === "arr" && plugin.enabled);
      return json(response, { enabled, ...sync, pairs: enabled ? pairs : {} });
    },
  };
}

export function createArrSettingsFixture({ json, readBody, plugins }) {
  const seed = JSON.parse(process.env.HEARALONG_FIXTURE_ARR_SEED ?? "null");
  let options = seed?.options ?? { ongoing: false, backfill: false };
  let connections = seed?.connections ?? profiles;
  let lastResult = seed?.lastResult ?? null;
  let pending = null;
  let lastDiscarded;
  let requested = false;

  function cancelPendingEdit(request, response, url) {
    if (request.method !== "DELETE" || !url.pathname.startsWith("/api/setup/arr-connections/")) return false;
    if (!pending || Date.now() >= pending.claimedAt || !url.pathname.endsWith("/" + pending.revision))
      json(response, { error: "Edit already claimed." }, 409);
    else {
      lastDiscarded = { revision: pending.revision, result: "cancelled" };
      pending = null;
      response.writeHead(204).end();
    }
    return true;
  }

  const handlers = {
    "/api/setup/arr-connections/test": async (request, response) => {
      if (request.method !== "POST") return json(response, { error: "Method not handled by Arr fixture." }, 405);
      const { kind, roles } = await readBody(request);
      const pair = [`primary_${kind}`, `ad_${kind}`];
      if (
        !["radarr", "sonarr"].includes(kind) ||
        Object.keys(roles ?? {}).length !== 2 ||
        !pair.every(role => roles[role]?.endpoint)
      ) {
        return json(response, { error: "Provide one complete Arr pair." }, 400);
      }
      return json(response, {
        results: pair.map(role => ({
          role,
          status: roles[role].libraryRoot === "/fixture-rejected" ? "configuration" : "passed",
        })),
      });
    },
    "/api/setup/companion-search": async (request, response) => {
      const enabled = process.env.HEARALONG_FIXTURE_SEARCH === "1";
      if (request.method === "GET")
        return json(response, {
          enabled,
          accepting: enabled && !requested,
          requests: requested
            ? [{ identity: "tmdb:42", phase: "waiting-import" }]
            : enabled && process.env.HEARALONG_FIXTURE_LARGE_QUEUE === "1"
              ? [{ identity: "tmdb:42", phase: "unsent" }]
              : [],
        });
      const body = await readBody(request);
      if (!enabled || requested || body.identity !== "tmdb:42" || body.confirmed !== true)
        return json(response, { error: "Search not accepted." }, 409);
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
        return json(response, {
          editable,
          canTest: editable,
          connections,
          lastResult,
          pendingRevision: pending?.revision ?? null,
          pendingStage: pending ? (Date.now() < pending.claimedAt ? "staged" : "claimed") : undefined,
          lastDiscarded,
        });
      }
      if (request.method !== "PUT") return json(response, { error: "Method not handled by Arr fixture." }, 405);
      if (!editable || pending) return json(response, { error: "Arr controller is offline or busy." }, 409);
      const { roles, kind, expectedRevision } = await readBody(request);
      if (expectedRevision !== (lastResult?.revision ?? null))
        return json(response, { error: "Arr settings changed in another tab." }, 409);
      pending = {
        revision: randomUUID(),
        claimedAt: Date.now() + 2_500,
        readyAt: Date.now() + 6_000,
        connections: [
          ...connections.filter(row => !row.role.endsWith(`_${kind}`)),
          ...Object.entries(roles).map(([role, { endpoint, libraryRoot }]) => ({ role, endpoint, libraryRoot })),
        ],
      };
      return json(response, { revision: pending.revision }, 202);
    },
    ...syncHandlers(json, () => connections, plugins, readBody),
    "/api/setup/search-schedule": scheduleFixture({
      json,
      readBody,
      current: () => ({ connections, plugins, inventory: options }),
    }),
    "/api/setup/companion-inventory": async (request, response) => {
      if (request.method === "PUT") {
        options = await readBody(request);
        return json(response, options);
      }
      return json(response, {
        configured: true,
        available: true,
        options,
        next: null,
        scans: [{ kind: "movie", state: "unknown", checked: 2, total: 2, held: 0, example: "", lastGood: null }],
        findings: [
          { identity: "tmdb:42", state: "missing", label: "Prairie Signal (2026)" },
          { identity: "tmdb:43", state: "unknown", label: "Northern Lights (2026)" },
        ],
      });
    },
  };
  return { handlers, cancelPendingEdit };
}
