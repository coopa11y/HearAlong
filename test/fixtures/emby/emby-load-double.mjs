import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

export async function embyLoadDouble(size) {
  const audio = (Index, Title, extra = {}) => ({
    Index,
    Type: "Audio",
    Language: "eng",
    Codec: "aac",
    Title,
    ...extra,
  });
  const normal = audio(1, "English");
  const mediaPath = index => (index === 0 ? "/bench/media/Fixture.mkv" : `/bench/media/missing-${index}.mkv`);
  const movies = Array.from({ length: size }, (_, index) => ({
    Id: `item-${index}`,
    Type: index % 3 ? "Movie" : "Episode",
    Name: `Fixture Title ${index}`,
    ...(index % 3
      ? {}
      : { SeriesName: `Fixture Series ${Math.floor(index / 45)}`, ParentIndexNumber: 1, IndexNumber: index % 45 }),
    Path: mediaPath(index),
    RunTimeTicks: 900_000_000,
    MediaSources: [
      {
        Id: `source-${index}`,
        Path: mediaPath(index),
        RunTimeTicks: 900_000_000,
        DefaultAudioStreamIndex: 1,
        MediaStreams:
          index === 0 ? [normal, audio(2, "English Audio Description", { IsVisualImpaired: true })] : [normal],
      },
    ],
  }));
  let session;
  let socket;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const { pathname } = url;
    const respond = (value, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (pathname === "/emby/Users/benchmark")
      return respond({ Id: "benchmark", Name: "Benchmark", Policy: { IsDisabled: false } });
    if (pathname === "/emby/Users") return respond([{ Id: "benchmark", Name: "Benchmark" }]);
    if (pathname === "/emby/System/Info") return respond({ Id: "fixture-server", ServerName: "Load Fixture" });
    if (pathname === "/emby/Library/VirtualFolders") return respond([{ Name: "Fixture", Locations: ["/bench/media"] }]);
    if (pathname === "/emby/System/Info/Public") return respond({ Id: "fixture-server" });
    if (pathname === "/emby/Users/AuthenticateByName" && request.method === "POST") {
      if (request.headers["x-emby-token"]) return respond(null, 401);
      request.resume();
      return respond({
        User: { Id: "benchmark", Policy: { IsAdministrator: false } },
        AccessToken: "fixture-playback-token",
      });
    }
    if (pathname === "/emby/Users/benchmark/Items/item-0") return respond(movies[0]);
    if (pathname === "/emby/Users/benchmark/Items") {
      const offset = Number(url.searchParams.get("StartIndex"));
      await delay(25);
      return respond({
        Items: movies.slice(offset, offset + Number(url.searchParams.get("Limit"))),
        TotalRecordCount: size,
      });
    }
    if (pathname === "/emby/Sessions") return respond(session ? [session] : []);
    if (pathname === "/emby/Sessions/Capabilities/Full") return respond(null);
    if (pathname === "/emby/Sessions/Playing/Stopped") {
      session = undefined;
      return respond(null);
    }
    if (pathname === "/emby/Sessions/Playing" || pathname === "/emby/Sessions/Playing/Progress") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const state = JSON.parse(Buffer.concat(chunks));
      const deviceId = /DeviceId="([^"]+)"/.exec(request.headers["x-emby-authorization"] ?? "")?.[1];
      session = {
        Id: "fixture-session",
        DeviceId: deviceId,
        UserId: "benchmark",
        Client: "HearAlong Test Client",
        DeviceName: "Load Fixture",
        LastActivityDate: new Date().toISOString(),
        NowPlayingItem: movies[0],
        PlayState: state,
      };
      return respond(null);
    }
    const command = /^\/emby\/Sessions\/fixture-session\/Playing\/(Pause|Unpause)$/.exec(pathname)?.[1];
    if (command && socket) {
      // Test double only: emit the short, unmasked server message the existing fixture understands.
      const packet = Buffer.from(JSON.stringify({ MessageType: "Playstate", Data: { Command: command } }));
      socket.write(Buffer.concat([Buffer.from([0x81, packet.length]), packet]));
      return respond(null);
    }
    return respond({ error: "Unsupported fixture route" }, 404);
  });
  server.on("upgrade", (request, connection) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (
      url.pathname !== "/embywebsocket" ||
      url.searchParams.has("api_key") ||
      request.headers["x-emby-token"] !== "fixture-playback-token" ||
      !request.headers["sec-websocket-key"]
    ) {
      connection.destroy();
      return;
    }
    socket = connection;
    socket.on("error", () => socket.destroy());
    socket.on("data", data => {
      if ((data[0] & 0x0f) === 8) connection.end(Buffer.from([0x88, 0]));
    });
    const accept = createHash("sha1")
      .update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    seek(milliseconds) {
      if (session) session.PlayState.PositionTicks = milliseconds * 10_000;
    },
    changeCatalog() {
      for (let index = size - 128; index < size; index++) {
        const original = movies[index];
        movies[index] = {
          ...original,
          Id: `replacement-${index}`,
          Type: "Movie",
          Name: `Catalog change marker ${index}`,
          SeriesName: undefined,
        };
      }
    },
    close() {
      socket?.destroy();
      server.close();
    },
  };
}
