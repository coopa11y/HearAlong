import assert from "node:assert/strict";
import { test } from "node:test";
import { requireMatchingRelease } from "./image-release.mjs";

const revision = "a".repeat(40);
const version = "1.2.0-rc.1";
const image = (name, values = {}) => ({
  image: name,
  labels: {
    "io.hearalong.build": Object.hasOwn(values, "build") ? values.build : "42-1",
    "org.opencontainers.image.version": values.version ?? version,
    "org.opencontainers.image.revision": values.revision ?? revision,
    ...(values.source ? { "org.opencontainers.image.source": values.source } : {}),
  },
});

test("rejects mixed builds of the same version and commit, including missing build labels", () => {
  const app = image("app", { build: "42-1" });
  const worker = image("worker", { build: "42-2" });
  assert.throws(() => requireMatchingRelease([app, worker]), /different build/);
  assert.throws(() => requireMatchingRelease([app, image("worker", { build: undefined })]), /different build/);
  assert.throws(() => requireMatchingRelease([image("app")], { build: "42-2" }), /different build/);
  assert.deepEqual(requireMatchingRelease([app, image("worker", { build: "42-1" })]), { version, revision });
});

test("only tagged legacy releases accept a completely absent build label", () => {
  for (const version of ["1.0.0", "1.1.0"]) {
    const legacy = ["app", "worker", "controller"].map(name => image(name, { version, build: undefined }));
    assert.deepEqual(requireMatchingRelease(legacy, { version, revision }), { version, revision });
    assert.throws(() => requireMatchingRelease([...legacy, image("new", { version })]), /different build/);
  }
  for (const build of [undefined, "", "  ", null]) {
    const unlabelled = ["app", "worker", "controller"].map(name => image(name, { build }));
    assert.throws(() => requireMatchingRelease(unlabelled), /missing its io\.hearalong\.build label/);
  }
});

test("requires a single version and source commit for all production images", () => {
  const app = image("app");
  const worker = image("worker");
  const controller = image("controller");
  assert.deepEqual(requireMatchingRelease([app, worker, controller], { version, revision }), { version, revision });
  assert.throws(
    () => requireMatchingRelease([app, image("worker", { version: "1.1.0" }), controller]),
    /worker does not match/,
  );
  assert.throws(
    () => requireMatchingRelease([app, worker, image("controller", { revision: "b".repeat(40) })]),
    /controller does not match/,
  );
});

test("rejects unlabelled images and an unexpectedly old but internally matching set", () => {
  assert.throws(() => requireMatchingRelease([{ image: "app" }]), /app does not match/);
  assert.throws(
    () => requireMatchingRelease([image("app"), image("worker")], { version: "1.3.0", revision }),
    /app does not match/,
  );
});

test("CI requires the actual repository that built the candidate", () => {
  const source = "https://github.com/example/HearAlong";
  assert.deepEqual(
    requireMatchingRelease([image("app", { source }), image("worker", { source })], { version, revision, source }),
    { version, revision },
  );
  assert.throws(
    () =>
      requireMatchingRelease(
        [image("app", { source }), image("controller", { source: "https://github.com/example/AnotherRepository" })],
        { version, revision, source },
      ),
    /controller does not point to the repository/,
  );
});
