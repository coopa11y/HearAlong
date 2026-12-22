// Synthetic UI data only. This does not exercise production authentication.
export function createActivityFixture(json) {
  const notices = [
    {
      id: "a".repeat(64),
      title: "Companion preparation needs review",
      message: "2 items need attention.",
      occurredAt: "2026-11-24T15:00:00.000Z",
      scopeLabel: "This installation",
      scope: "installation",
      serverId: "",
      section: "preparation",
    },
  ];
  const refreshes = new Map();
  return function activityFixture(request, response, url) {
    const server = url.searchParams.get("server") ?? "default";
    const offline = process.env.HEARALONG_FIXTURE_WORKER_OFFLINE === "1";
    if (url.pathname === "/api/activity/notifications") {
      return json(
        response,
        offline && notices.length
          ? [
              {
                ...notices[0],
                title: "Preparation worker status unavailable",
                message: "The enabled worker has not reported recently.",
              },
            ]
          : notices,
      );
    }
    if (request.method === "POST" && url.pathname === `/api/activity/notifications/${"a".repeat(64)}/acknowledge`) {
      notices.length = 0;
      return response.writeHead(204).end();
    }
    if (url.pathname === "/api/media-server/health") {
      const failed = process.env.HEARALONG_FIXTURE_DIAGNOSTICS_FAILURE === "1" && server !== "default";
      return failed ? json(response, { status: "error" }, 503) : json(response, { status: "ok" });
    }
    if (url.pathname === "/api/library/scan-status") {
      const completeAt = refreshes.get(server);
      const scanning = Boolean(completeAt && Date.now() < completeAt);
      return json(response, {
        scanning,
        lastScanAt: completeAt && !scanning ? new Date(completeAt).toISOString() : "2026-11-24T15:00:00.000Z",
        lastFailureAt: null,
      });
    }
    if (url.pathname === "/api/library/refresh" && request.method === "POST") {
      refreshes.set(server, Date.now() + 350);
      return json(response, { status: "scanning" }, 202);
    }
    if (url.pathname === "/api/fixture/activity") return json(response, { refreshed: [...refreshes.keys()] });
    return false;
  };
}
