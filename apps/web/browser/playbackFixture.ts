import type { Page } from "@playwright/test";
import type { SessionStatus } from "@hearalong/shared";

export async function fixture(
  page: Page,
  sample: (status: SessionStatus, session: string | null) => void | Promise<void>,
) {
  const commands: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/control") || path.endsWith("/prepare")) commands.push(path);
  });
  const start = Date.now();
  await page.route(
    url => url.pathname === "/api/session",
    async route => {
      const status: SessionStatus = await (await route.fetch()).json();
      if (status.nowPlaying) {
        // Unknown provider runtime selects file playback. The fixture serves a
        // seekable WAV, not HLS. Keep Chromium and its real media APIs intact.
        status.nowPlaying.durationMs = 0;
        status.nowPlaying.positionMs = 5_000 + Date.now() - start;
      }
      await sample(status, new URL(route.request().url()).searchParams.get("sessionId"));
      await route.fulfill({ json: status });
    },
  );
  await page.goto("/");
  return commands;
}
