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
  assert.match(await shell.text(), /<title>HearAlong<\/title>/);
  console.log("Built server started and served setup JSON and the production web shell.");
} finally {
  await app?.close();
  await rm(scratch, { recursive: true, force: true });
}
