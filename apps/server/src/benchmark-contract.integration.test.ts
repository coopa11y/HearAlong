import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import type { ControlRequest, SessionStatus } from "@hearalong/shared";
import { providerFixture, serverFixture } from "./media-server-test-support.js";
import type { EmbySession } from "./emby.js";

const fixture = serverFixture();
const { sendControl } = createRequire(import.meta.url)("../../../scripts/bench/mixed-playback.mjs") as {
  sendControl: (
    call: (url: string, request: { method: "POST"; body: string }) => Promise<void>,
    selection: Pick<ControlRequest, "playbackTarget">,
    command: ControlRequest["command"],
  ) => Promise<void>;
};

it("runs the actual benchmark client against the signed-in command endpoint", async () => {
  const headers = { cookie: fixture.owner };
  const commands: string[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.includes("/Sessions/fixture-session/Playing/")) {
      commands.push(path);
      return new Response(null, { status: 204 });
    }
    const response = providerFixture(input, init);
    if (!path.endsWith("/Sessions")) return response;
    const [receiver] = (await response.json()) as [EmbySession];
    return Response.json([{ ...receiver, Id: "fixture-session" }]);
  });
  const status = (await fixture.app.inject({ url: "/api/session", headers })).json<SessionStatus>();
  const playbackTarget = status.playbackTarget;
  if (!playbackTarget) throw new Error("Provider did not return a current target");
  for (const command of ["pause", "unpause"] as const) {
    await sendControl(
      async (url, { method, body }) => {
        expect(JSON.parse(body)).toEqual({ command, playbackTarget } satisfies ControlRequest);
        const response = await fixture.app.inject({ method, url, headers, payload: JSON.parse(body) });
        expect(response.statusCode).toBe(204);
      },
      { playbackTarget },
      command,
    );
  }
  expect(commands).toEqual([
    "/emby/Sessions/fixture-session/Playing/Pause",
    "/emby/Sessions/fixture-session/Playing/Unpause",
  ]);
});
