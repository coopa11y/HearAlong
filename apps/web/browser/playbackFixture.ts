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
        // Never mask a broken playlist by overriding the transport in the test.
        if (status.nowPlaying.durationMs !== 0) throw new Error("Expected the file-only playback fixture");
        status.nowPlaying.positionMs = 5_000 + Date.now() - start;
      }
      await sample(status, new URL(route.request().url()).searchParams.get("sessionId"));
      await route.fulfill({ json: status });
    },
  );
  await page.goto("/");
  return commands;
}
