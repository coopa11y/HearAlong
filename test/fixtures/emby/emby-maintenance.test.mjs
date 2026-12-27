import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { embyLoadDouble } from "./emby-load-double.mjs";
import { provisionFixture } from "./provision-emby-test-user.mjs";

test("fixture provisioning refuses name adoption, binds a new ID and is read-only on rerun", async () => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "fixture-policy-"));
  try {
    const writes = [];
    const existing = { Id: "unrelated", Name: "Fixture user" };
    const created = { Id: "fixture-user", Name: "Fixture user", Policy: { IsAdministrator: false } };
    let users = [existing];
    const request = async (route, init) => {
      if (init) writes.push([route, JSON.parse(init.body)]);
      if (route === "/System/Info") return { Id: "fixture-server" };
      if (route === "/Users/Query") return { Items: users };
      if (route === "/Users/New" || route === "/Users/fixture-user") return created;
      return null;
    };
    const stateFile = path.join(root, "state.env");
    const options = {
      request,
      stateFile,
      userName: "Fixture user",
      folderIds: ["fixture-folder"],
      deviceId: "fixture-device",
    };
    await assert.rejects(provisionFixture(options), /matching name/);
    assert.deepEqual(writes, []);
    users = [];
    assert.deepEqual(await provisionFixture(options), { userId: "fixture-user", created: true });
    assert.deepEqual(writes[1][1].EnabledFolders, ["fixture-folder"]);
    assert.deepEqual(writes[1][1].EnabledDevices, ["fixture-device"]);
    assert.equal(writes[1][1].EnableAllFolders, false);
    assert.equal(writes[1][1].EnableAllDevices, false);
    assert.match(await readFile(stateFile, "utf8"), /EMBY_TEST_SERVER_ID=fixture-server/);
    if (process.getuid) assert.equal((await stat(stateFile)).mode & 0o777, 0o600);
    writes.length = 0;
    assert.deepEqual(await provisionFixture(options), { userId: "fixture-user", created: false });
    assert.deepEqual(writes, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const phase of ["policy", "password", "publication", "unknown ID"]) {
  test(`fixture provisioning recovers after ${phase} without adopting another user`, async () => {
    const root = await mkdtemp(path.join(await realpath(tmpdir()), "fixture-recovery-"));
    const stateFile = path.join(root, "state.env");
    const created = { Id: "exact-fixture-id", Name: "Recovery fixture", Policy: { IsAdministrator: false } };
    let failing = true;
    const mutations = [];
    const request = async (route, init) => {
      if (init?.method === "POST") mutations.push(route);
      if (route === "/System/Info") return { Id: "fixture-server" };
      if (route === "/Users/Query") return { Items: [{ Id: "unrelated", Name: "Other account" }] };
      if (route === "/Users/New") {
        if (phase === "unknown ID") throw new Error("fixture lost response");
        return created;
      }
      if (route === "/Users/exact-fixture-id") return created;
      if (failing && route === `/Users/exact-fixture-id/${phase === "policy" ? "Policy" : "Password"}`) {
        if (phase === "publication") await mkdir(stateFile);
        else throw new Error("fixture rejected write");
      }
      return null;
    };
    const options = {
      request,
      stateFile,
      userName: created.Name,
      folderIds: ["fixture-folder"],
      deviceId: "fixture-device",
    };
    try {
      await assert.rejects(provisionFixture(options));
      failing = false;
      if (phase === "unknown ID") await assert.rejects(provisionFixture(options), /did not durably record an ID/);
      else {
        if (phase === "publication") await rm(stateFile, { recursive: true });
        assert.deepEqual(await provisionFixture(options), { userId: created.Id, created: true });
      }
      assert.equal(mutations.filter(route => route === "/Users/New").length, 1);
      assert.ok(
        mutations.every(route =>
          ["/Users/New", "/Users/exact-fixture-id/Policy", "/Users/exact-fixture-id/Password"].includes(route),
        ),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("playback fixture uses the dedicated account and header-only WebSocket authentication", async () => {
  const server = await embyLoadDouble(1);
  try {
    const script = fileURLToPath(new URL("./emby-playback-fixture.mjs", import.meta.url));
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [script, "item-0"], {
      timeout: 10_000,
      env: {
        ...process.env,
        EMBY_URL: server.url,
        EMBY_API_KEY: "unused-fixture-admin-key",
        EMBY_TEST_STATE_FILE: "",
        EMBY_TEST_USERNAME: "Fixture listener",
        EMBY_TEST_PASSWORD: "unused-fixture-password",
        EMBY_TEST_USER_ID: "benchmark",
        EMBY_TEST_DEVICE_ID: "fixture-device",
        EMBY_TEST_SERVER_ID: "fixture-server",
        EMBY_TEST_DURATION_SECONDS: "0.1",
      },
    });
    assert.equal(JSON.parse(stdout.trim()).sessionId, "fixture-session");
    assert.doesNotMatch(stdout + stderr, /fixture-playback-token|unused-fixture-admin-key|unused-fixture-password/);
  } finally {
    server.close();
  }
});
