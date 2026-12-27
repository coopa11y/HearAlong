import type { FastifyInstance } from "fastify";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const url = "/assets/index-ABCDEFGH.js";
const script = Buffer.from("export const greeting = 'HearAlong';\n");
const html = `<!doctype html><script type="module" src="${url}"></script>`;
const versions = [
  { encoding: "identity", suffix: "", payload: script },
  { encoding: "br", suffix: ".br", payload: brotliCompressSync(script) },
  { encoding: "gzip", suffix: ".gz", payload: gzipSync(script) },
];
let root: string;
let app: FastifyInstance;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "hearalong-static-"));
  const web = join(root, "web");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("HEARALONG_DECODER_SOCKET", join(root, "decoder.sock"));
  vi.stubEnv("HEARALONG_CONFIG_DIR", join(root, "config"));
  vi.stubEnv("BROWSER_AUDIO_ROOT", join(root, "audio"));
  vi.stubEnv("WEB_ROOT", web);
  vi.stubEnv("HEARALONG_REQUIRE_HTTPS", "0");
  vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", "");
  vi.stubEnv("EMBY_URL", undefined);
  await mkdir(join(web, "assets"), { recursive: true });
  await writeFile(join(web, "index.html"), html);
  for (const { suffix, payload } of versions) await writeFile(join(web, url + suffix), payload);
  const { createApp } = await import("./app.js");
  app = await createApp();
});

afterAll(async () => {
  await app?.close();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

it.each(versions)(
  "serves the $encoding JS representation with a cache-safe Vary header",
  async ({ encoding, payload }) => {
    const response = await app.inject({ url, headers: { "accept-encoding": encoding } });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toMatch(/javascript/i);
    expect(response.headers["content-encoding"]).toBe(encoding === "identity" ? undefined : encoding);
    expect(response.headers.vary).toMatch(/\baccept-encoding\b/i);
    expect(response.rawPayload).toEqual(payload);
  },
);

it("keeps compression sidecars private and reserves HTML fallback for navigation", async () => {
  for (const path of [url + ".br", url + ".gz", "/assets/missing-ABCDEFGH.js"]) {
    expect((await app.inject({ url: path, headers: { accept: "*/*" } })).statusCode).toBe(404);
  }
  const page = await app.inject({ url: "/browse", headers: { accept: "text/html", "accept-encoding": "br, gzip" } });
  expect(page.statusCode).toBe(200);
  expect(page.body).toBe(html);
});

it("serves setup status without compression or caching", async () => {
  const status = await app.inject({ url: "/api/setup/status", headers: { "accept-encoding": "br, gzip" } });
  expect(status.statusCode).toBe(200);
  expect(status.headers["content-type"]).toContain("application/json");
  expect(status.headers["content-encoding"]).toBeUndefined();
  expect(status.headers["cache-control"]).toContain("no-store");
});
