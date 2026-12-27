import { describe, expect, it, vi } from "vitest";
import type { EmbySession } from "./emby.js";
import { providerFixture, serverFixture } from "./media-server-test-support.js";

describe("TV commands across a server upgrade", () => {
  const fixture = serverFixture();

  it("binds pause and resume to the same title and file, not just a reused session or source ID", async () => {
    const headers = { cookie: fixture.owner };
    const control = (payload: object) =>
      fixture.app.inject({ method: "POST", url: "/api/session/same-session/control", headers, payload });
    let itemId = "episode-1";
    let file = "/original.mkv";
    const commands: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input));
      if (init?.method === "POST") commands.push(pathname);
      const response = providerFixture(input, init);
      if (!pathname.endsWith("/Sessions")) return response;
      const [receiver] = (await response.json()) as [EmbySession];
      const item = receiver.NowPlayingItem!;
      item.Id = itemId;
      item.MediaSources![0]!.Path = file;
      return Response.json([receiver]);
    });
    const staleBrowser = await control({ command: "pause" });
    expect(staleBrowser.statusCode).toBe(400);
    expect(staleBrowser.json().error).toMatch(/reload HearAlong/i);
    const readTarget = async () => (await fixture.app.inject({ url: "/api/session", headers })).json().playbackTarget;
    const first = await readTarget();
    itemId = "episode-2";
    expect((await control({ command: "pause", playbackTarget: first })).statusCode).toBe(409);
    const second = await readTarget();
    file = "/replacement.mkv";
    expect((await control({ command: "unpause", playbackTarget: second })).statusCode).toBe(409);
    expect(commands).toEqual([]);
    expect((await control({ command: "pause", playbackTarget: await readTarget() })).statusCode).toBe(204);
    expect(commands).toEqual(["/emby/Sessions/same-session/Playing/Pause"]);
  });

  it("requires a fresh edition and an explicit choice before sending any TV command", async () => {
    const headers = { cookie: fixture.owner };
    const prepare = (payload: object) =>
      fixture.app.inject({ method: "POST", url: "/api/session/same-session/prepare", headers, payload });
    const readTarget = async () => {
      const status = await fixture.app.inject({ url: "/api/session?sessionId=same-session", headers });
      expect(status.statusCode).toBe(200);
      expect(status.json().supportsRemoteAudioSelection).toBe(true);
      return status.json().playbackTarget as string;
    };
    let source = "original";
    const commands: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input));
      if (init?.method === "POST") {
        commands.push(pathname);
        expect(JSON.parse(String(init.body))).toEqual({ Arguments: { Index: "1" } });
        return new Response(null, { status: 204 });
      }
      const response = providerFixture(input, init);
      if (!pathname.endsWith("/Sessions")) return response;
      const [receiver] = (await response.json()) as [EmbySession];
      receiver.SupportedCommands = ["SetAudioStreamIndex"];
      receiver.PlayState = { ...receiver.PlayState, MediaSourceId: source, AudioStreamIndex: 0 };
      const edition = receiver.NowPlayingItem?.MediaSources?.[0];
      if (!edition?.MediaStreams) throw new Error("Missing fixture edition");
      edition.Id = source;
      edition.MediaStreams.push({ Type: "Audio", Language: "spa", Index: 1 });
      return Response.json([receiver]);
    });

    // The previous browser bundle sent only the index and displayed the JSON error verbatim.
    const oldClient = await prepare({ streamIndex: 1 });
    expect(oldClient.statusCode).toBe(400);
    expect(oldClient.json().error).toMatch(/reload HearAlong.*choose the TV track again/i);
    const stale = await readTarget();
    source = "alternate-cut";
    const wrongEdition = await prepare({ streamIndex: 1, playbackTarget: stale });
    expect(wrongEdition.statusCode).toBe(409);
    const current = await readTarget();
    expect(current).not.toBe(stale);
    expect(commands).toEqual([]);

    const selected = await prepare({ streamIndex: 1, playbackTarget: current });
    expect(selected.statusCode).toBe(200);
    expect(selected.json()).toMatchObject({ streamIndex: 1, changed: true });
    expect(commands).toEqual(["/emby/Sessions/same-session/Command/SetAudioStreamIndex"]);
  });
});
