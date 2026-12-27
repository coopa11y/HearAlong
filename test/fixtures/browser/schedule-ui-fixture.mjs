import { createHash, randomUUID } from "node:crypto";
import { defaultSearchSchedule, searchScheduleReasons } from "../../../packages/shared/src/search-schedule.ts";

function candidates(options) {
  return [
    ...(options.radarr ? [{ identity: "tmdb:42", label: "Prairie Signal (2026)" }] : []),
    ...(options.sonarr ? [{ identity: "tvdb:31:1:3", label: "Example series S01E03" }] : []),
  ];
}

function report(state, inventory) {
  const { options, paused, requested } = state;
  const now = Math.floor(Date.now() / 1000);
  const enabled = inventory.ongoing || (inventory.backfill && options.backfill);
  const preview = enabled ? candidates(options) : [];
  const reason = paused ? "paused" : !enabled ? "inventory" : requested ? "running" : "waiting";
  return {
    checkedAt: now,
    nextRun: paused ? null : now + options.intervalHours * 3600,
    eligible: preview.length,
    cooldown: 0,
    used: 0,
    downloads: paused ? null : 0,
    pendingImports: 0,
    lastRun: null,
    submitted: 0,
    skipped: 0,
    running: requested,
    reason: searchScheduleReasons[reason],
    preview,
  };
}

function validEdit(page, body) {
  const { options, paused, pairs, available, requested } = page;
  if (body.revision !== page.revision) return false;
  if (body.options) {
    const { enabled, radarr, sonarr } = body.options;
    if (!enabled) return !Object.hasOwn(body, "approval");
    return (
      available &&
      body.approval === page.approval &&
      (radarr || sonarr) &&
      (!radarr || pairs.radarr) &&
      (!sonarr || pairs.sonarr)
    );
  }
  if (!options.enabled) return false;
  if (body.action === "pause") return !paused;
  if (body.action === "resume") return available && paused;
  return body.action === "run" && available && !paused && !requested && Boolean(page.report);
}

export function scheduleFixture({ json, readBody, current }) {
  let state = { options: { ...defaultSearchSchedule }, revision: "", paused: false, requested: false };
  return async (request, response) => {
    const { connections, plugins, inventory } = current();
    const available =
      process.env.HEARALONG_FIXTURE_SCHEDULE !== "0" &&
      plugins.some(plugin => plugin.capability === "arr" && plugin.enabled && plugin.connection === "ready");
    const connected = kind =>
      available && ["primary", "ad"].every(prefix => connections.some(row => row.role === prefix + "_" + kind));
    const page = {
      ...state,
      available,
      requiresApproval: false,
      approval: createHash("sha256").update(JSON.stringify(connections)).digest("hex"),
      pairs: { radarr: connected("radarr"), sonarr: connected("sonarr") },
      report: available && state.options.enabled ? report(state, inventory) : null,
    };
    if (request.method === "GET") return json(response, page);
    const body = await readBody(request);
    if (request.method !== (body.options ? "PUT" : "POST") || !validEdit(page, body)) {
      return json(response, { error: "The search schedule changed or the controller is unavailable." }, 409);
    }
    const options = body.options ?? state.options;
    state = {
      revision: randomUUID(),
      options,
      paused: options.enabled && (body.options ? state.paused : body.action === "pause"),
      requested: body.action === "run",
    };
    return json(response, { ...page, ...state, report: null });
  };
}
