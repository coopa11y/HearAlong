import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const scratch = await mkdtemp(join(tmpdir(), "hearalong-startup-"));
// A smoke test must never act on the caller's real mounts or provider.
for (const key of Object.keys(process.env)) {
  if (/^(?:HEARALONG_|ADSYNC_|EMBY_|JELLYFIN_)/i.test(key)) delete process.env[key];
}
Object.assign(process.env, {
  NODE_ENV: "test",
  HEARALONG_CONFIG_DIR: join(scratch, "config"),
  BROWSER_AUDIO_ROOT: join(scratch, "cache"),
  WEB_ROOT: fileURLToPath(new URL("../../apps/web/dist", import.meta.url)),
});
let app;
try {
  const { createApp } = await import("../../apps/server/dist/app.js");
  app = await createApp();
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const response = await fetch(origin + "/api/setup/status", { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).mode, "setup");
  const shell = await fetch(origin + "/", { signal: AbortSignal.timeout(5000) });
  assert.equal(shell.status, 200);
  const html = await shell.text();
  assert.match(html, /<title>HearAlong<\/title>/);
  const scripts = [...html.matchAll(/\b(?:src|href)="(\/assets\/[\w-]+\.js)"/g)].map(match => match[1]);
  assert.ok(scripts.length, "No production entry scripts found");
  const sizes = { identity: 0, gzip: 0, br: 0 };
  for (const path of scripts) {
    let original;
    for (const encoding of Object.keys(sizes)) {
      const asset = await fetch(origin + path, {
        headers: { "accept-encoding": encoding },
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(asset.status, 200);
      assert.equal(asset.headers.get("content-encoding"), encoding === "identity" ? null : encoding);
      const bytes = await asset.bytes();
      original ??= bytes;
      assert.deepEqual(bytes, original);
      const length = Number(asset.headers.get("content-length"));
      assert.ok(length > 0);
      sizes[encoding] += length;
    }
  }
  console.log("Production entry scripts, total encoded bytes:", sizes);
  console.log("Built server started and served setup JSON and the production web shell.");
} finally {
  await app?.close();
  await rm(scratch, { recursive: true, force: true });
}
