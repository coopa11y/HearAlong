import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveDeployedImages, resolveReleaseImages } from "./image-targets.mjs";

const owner = { GITHUB_REPOSITORY_OWNER: "ExampleOwner" };
const privateRepo = { ...owner, HEARALONG_REPOSITORY_PRIVATE: "true", GITHUB_REPOSITORY: "ExampleOwner/Staging" };
const publicRepo = { ...owner, HEARALONG_REPOSITORY_PRIVATE: "false", GITHUB_REPOSITORY: "ExampleOwner/HearAlong" };
const publicRelease = {
  ...publicRepo,
  HEARALONG_PUBLISH_IMAGES: "true",
  HEARALONG_APP_IMAGE_NAME: "hearalong-server",
  HEARALONG_WORKER_IMAGE_NAME: "hearalong-preparation-worker",
  HEARALONG_CONTROLLER_IMAGE_NAME: "hearalong-arr-controller",
};
const digest = letter => `sha256:${letter.repeat(64)}`;

test("the private checkout rename does not change where its versioned images are published", () => {
  assert.deepEqual(resolveReleaseImages(privateRepo), {
    app: "ghcr.io/exampleowner/hearalong",
    worker: "ghcr.io/exampleowner/hearalong-worker",
    controller: "ghcr.io/exampleowner/hearalong-controller",
  });
  assert.equal(
    resolveReleaseImages({
      ...privateRepo,
      HEARALONG_IMAGE_NAMESPACE: "another-owner",
      HEARALONG_CONTROLLER_IMAGE_NAME: "independent-controller",
    }).controller,
    "ghcr.io/another-owner/independent-controller",
  );
});

test("the public repository requires explicit publish opt-in and independent role names", () => {
  assert.throws(() => resolveReleaseImages(publicRepo), /not enabled/);
  assert.throws(
    () => resolveReleaseImages({ ...publicRepo, HEARALONG_PUBLISH_IMAGES: "true" }),
    /HEARALONG_APP_IMAGE_NAME/,
  );
  assert.throws(
    () => resolveReleaseImages({ ...publicRelease, HEARALONG_CONTROLLER_IMAGE_NAME: "hearalong-worker" }),
    /legacy private/,
  );
  assert.throws(
    () => resolveReleaseImages({ ...publicRelease, HEARALONG_CONTROLLER_IMAGE_NAME: "hearalong-server" }),
    /distinct/,
  );
  assert.throws(() => resolveReleaseImages({ ...publicRelease, HEARALONG_REPOSITORY_PRIVATE: "" }), /visibility/);
  assert.deepEqual(resolveReleaseImages(publicRelease), {
    app: "ghcr.io/exampleowner/hearalong-server",
    worker: "ghcr.io/exampleowner/hearalong-preparation-worker",
    controller: "ghcr.io/exampleowner/hearalong-arr-controller",
  });
});

test("publication rejects tags, external registry prefixes, and Actions output line breaks", () => {
  for (const name of ["hearalong:latest", "ghcr.io/exampleowner/app", "hearalong\napp=unreviewed", "hearalong\n"]) {
    assert.throws(
      () => resolveReleaseImages({ ...publicRelease, HEARALONG_APP_IMAGE_NAME: name }),
      /HEARALONG_APP_IMAGE_NAME/,
    );
  }
  assert.throws(
    () => resolveReleaseImages({ ...publicRelease, HEARALONG_IMAGE_NAMESPACE: "registry.invalid/exampleowner" }),
    /HEARALONG_IMAGE_NAMESPACE/,
  );
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("image-targets.mjs", import.meta.url)), "publish"],
    { env: { ...publicRelease, HEARALONG_WORKER_IMAGE_NAME: "bad\napp=unreviewed" }, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, /unreviewed/);
});

test("deployment scans use complete immutable references independent of publish settings", () => {
  const app = `ghcr.io/installed-owner/hearalong-server@${digest("a")}`;
  const worker = `ghcr.io/installed-owner/hearalong-preparation-worker@${digest("b")}`;
  const controller = `ghcr.io/installed-owner/hearalong-arr-controller@${digest("c")}`;
  const complete = {
    ...publicRepo,
    HEARALONG_DEPLOYED_APP_IMAGE: app,
    HEARALONG_DEPLOYED_WORKER_IMAGE: worker,
    HEARALONG_DEPLOYED_CONTROLLER_IMAGE: controller,
  };
  assert.deepEqual(resolveDeployedImages(complete), { app, worker, controller });
  assert.throws(
    () => resolveDeployedImages({ ...complete, HEARALONG_DEPLOYED_WORKER_IMAGE: "" }),
    /HEARALONG_DEPLOYED_WORKER_IMAGE/,
  );
  assert.throws(
    () => resolveDeployedImages({ ...complete, HEARALONG_DEPLOYED_APP_IMAGE: app.replace("@sha256:", ":") }),
    /exact/,
  );
  assert.throws(
    () =>
      resolveDeployedImages({
        ...complete,
        HEARALONG_DEPLOYED_APP_IMAGE: app.replace("hearalong-server", "hearalong"),
      }),
    /legacy private/,
  );
});

test("existing private digest-only variables retain their old image targets across a rename", () => {
  const env = {
    ...privateRepo,
    HEARALONG_DEPLOYED_APP_DIGEST: digest("a"),
    HEARALONG_DEPLOYED_WORKER_DIGEST: digest("b"),
    HEARALONG_DEPLOYED_CONTROLLER_DIGEST: digest("c"),
  };
  assert.deepEqual(resolveDeployedImages(env), {
    app: `ghcr.io/exampleowner/hearalong@${digest("a")}`,
    worker: `ghcr.io/exampleowner/hearalong-worker@${digest("b")}`,
    controller: `ghcr.io/exampleowner/hearalong-controller@${digest("c")}`,
  });
  assert.throws(() => resolveDeployedImages({ ...env, HEARALONG_DEPLOYED_APP_IMAGE: "unreviewed" }), /exact/);
});
