import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { requirePinnedImages } from "./release/pinned-compose.mjs";
import { checkCustomEnvironment } from "./release/check-compose-environment.mjs";

const fakeImage = part => `example.invalid/hearalong-${part}@sha256:${"a".repeat(64)}`;
const values = {
  MOVIES_HOST_PATH: "/sample/movies",
  TV_HOST_PATH: "/sample/tv",
  COMPANION_MOVIES_HOST_PATH: "/sample/companion/movies",
  COMPANION_TV_HOST_PATH: "/sample/companion/tv",
  PROVIDER_MOVIES_PATH: "/provider/movies",
  PROVIDER_TV_PATH: "/provider/tv",
  MEDIA_NETWORK_NAME: "sample-private-arr",
  HEARALONG_APP_IMAGE: fakeImage("app"),
  HEARALONG_WORKER_IMAGE: fakeImage("worker"),
  HEARALONG_CONTROLLER_IMAGE: fakeImage("controller"),
  HEARALONG_ENV_FILE: ".env.example",
};

// Verify the shipped URLs and opt-in example, even if the operator has local overrides.
const arrUrls = ["PRIMARY_RADARR_URL", "COMPANION_RADARR_URL", "PRIMARY_SONARR_URL", "COMPANION_SONARR_URL"];
const inherited = { ...process.env };
for (const key of [...arrUrls, "AD_RADARR_URL", "AD_SONARR_URL", "HEARALONG_TRUSTED_HTTP_ARR_ORIGINS"]) {
  delete inherited[key];
}

function resolveWithProfiles(extra, profiles, overrides) {
  const result = spawnSync(
    "docker",
    [
      "compose",
      "--env-file",
      ".env.example",
      "-f",
      "compose.example.yaml",
      ...overrides.flatMap(name => ["-f", `examples/docker/${name}.yaml`]),
      ...profiles.flatMap(name => ["--profile", name]),
      "config",
      "--format",
      "json",
    ],
    { encoding: "utf8", env: { ...inherited, ...values, ...extra } },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
const resolveWithEnvironment = (extra, ...overrides) =>
  resolveWithProfiles(extra, ["media-preparation", "arr-automation"], overrides);
const resolve = (...overrides) => resolveWithEnvironment({}, ...overrides);
assert.deepEqual(Object.keys(resolveWithProfiles({ COMPOSE_PROFILES: "" }, [], []).services).sort(), [
  "hearalong",
  "hearalong-decoder",
]);

const base = resolve();
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
for (const manifest of ["apps/server/package.json", "apps/web/package.json", "packages/shared/package.json"]) {
  assert.equal(JSON.parse(readFileSync(manifest, "utf8")).version, version, manifest);
}
for (const service of Object.values(base.services)) {
  assert.ok(service.image.endsWith(`:${version}`));
  assert.equal(service.build?.args?.VERSION, version);
}
for (const file of ["Dockerfile", "ops/preparation/Dockerfile", "ops/preparation/Controller.Dockerfile"]) {
  const source = readFileSync(file, "utf8");
  assert.ok(source.split(/\r?\n/).includes(`ARG VERSION=${version}`));
  assert.ok(source.includes('org.opencontainers.image.version="${VERSION}"'));
}
assert.equal(base.services.hearalong.depends_on["hearalong-decoder"].condition, "service_healthy");
assert.equal(base.services["hearalong-decoder"].network_mode, "none");
assert.equal(base.services["preparation-worker"].network_mode, "none");
assert.ok(base.services["preparation-tools"].profiles.includes("media-preparation"));
const controller = base.services["hearalong-arr-controller"];
assert.equal(controller.environment.HEARALONG_TRUSTED_HTTP_ARR_ORIGINS, "", "Private HTTP must be opt-in");
const example = readFileSync(".env.example", "utf8").match(/^# HEARALONG_TRUSTED_HTTP_ARR_ORIGINS=(.+)$/m);
assert.ok(example, "Missing commented Arr HTTP example");
const origins = arrUrls.map(key => new URL(controller.environment[key]).origin);
assert.deepEqual(example[1].split(",").sort(), origins.sort(), "Arr example must match the default Compose origins");
const trusted = resolveWithEnvironment({ HEARALONG_TRUSTED_HTTP_ARR_ORIGINS: example[1] });
assert.equal(trusted.services["hearalong-arr-controller"].environment.HEARALONG_TRUSTED_HTTP_ARR_ORIGINS, example[1]);
for (const service of [controller, base.services.hearalong]) {
  assert.equal(service.environment.HEARALONG_COMPANION_SYNC, "0");
}
const sync = resolveWithEnvironment({ HEARALONG_COMPANION_SYNC: "1" });
for (const service of [sync.services["hearalong-arr-controller"], sync.services.hearalong]) {
  assert.equal(service.environment.HEARALONG_COMPANION_SYNC, "1");
}
assert.deepEqual(controller.profiles, ["arr-automation"]);
const preparation = base.services["preparation-worker"];
assert.deepEqual(preparation.profiles, ["media-preparation"]);
for (const [service, readOnly] of [
  [base.services.hearalong, false],
  [controller, true],
  [preparation, true],
]) {
  assert.equal(service.environment.HEARALONG_PLUGIN_POLICY_PATH, "/worker-policy/plugins.json");
  assert.ok(
    service.volumes.some(
      volume =>
        volume.source === "worker-policy" &&
        volume.target === "/worker-policy" &&
        Boolean(volume.read_only) === readOnly,
    ),
  );
}
assert.equal(controller.environment.HEARALONG_ARR_ACTIVE_DIR, "/arr-active");
assert.ok(controller.volumes.some(volume => volume.source === "arr-active" && volume.target === "/arr-active"));
assert.ok(!controller.volumes.some(volume => volume.source === "arr-settings"));
for (const [name, service] of Object.entries(base.services)) {
  if (name === "hearalong-arr-controller") continue;
  assert.ok(!service.volumes.some(volume => ["arr-active", "arr-settings"].includes(volume.source)));
  assert.equal(service.environment?.HEARALONG_ARR_ACTIVE_DIR, undefined);
}
assert.ok(
  base.services.hearalong.volumes.some(volume => volume.source === "arr-intake" && volume.target === "/arr-settings"),
);

const preparationOptions = {
  HEARALONG_PREPARATION_DEVICE: "cpu",
  HEARALONG_PREPARATION_THREADS: "2",
  HEARALONG_PREPARATION_CACHE_DIR: "/state/custom-cache",
};
const withPreparationOptions = resolveWithEnvironment(preparationOptions);
const withCpuOverride = resolveWithEnvironment({ HEARALONG_PREPARATION_CPUS: "1.5" });
for (const name of ["preparation-worker", "preparation-tools"]) {
  assert.equal(Number(base.services[name].cpus), 2, name);
  assert.equal(Number(withCpuOverride.services[name].cpus), 1.5, name);
  assert.equal(base.services[name].environment.HEARALONG_PREPARATION_THREADS, "2", name);
  const environment = withPreparationOptions.services[name].environment;
  for (const [key, value] of Object.entries(preparationOptions)) assert.equal(environment[key], value, name);
  assert.ok(!Object.keys(environment).some(key => key.startsWith("ADSYNC_")), name);
}

const legacyMounts = resolveWithEnvironment({
  HEARALONG_PREPARATION_STATE_PATH: "",
  HEARALONG_PREPARATION_CONTROL_PATH: "",
  COMPANION_MEDIA_PATH: "",
  ADSYNC_STATE_PATH: "/legacy/state",
  ADSYNC_CONTROL_PATH: "/legacy/control",
  AD_MEDIA_PATH: "/legacy/companion",
});
for (const [source, target] of [
  ["/legacy/state", "/preparation-state"],
  ["/legacy/control", "/preparation-control"],
  ["/legacy/companion", "/media-companion"],
]) {
  assert.ok(
    legacyMounts.services.hearalong.volumes.some(volume => volume.source === source && volume.target === target),
  );
}

const split = resolve("split-libraries", "external-arr-network");
const roots = ["/library-movies", "/library-tv", "/companion-movies", "/companion-tv"];
assert.equal(split.networks.media.external, true);
assert.equal(split.networks.media.name, values.MEDIA_NETWORK_NAME);
for (const service of Object.values(split.services)) {
  for (const target of roots) assert.ok(service.volumes.some(volume => volume.target === target && volume.read_only));
}
const decoderRoots = split.services["hearalong-decoder"].environment.HEARALONG_DECODER_INPUT_ROOTS.split(":");
for (const root of roots) assert.ok(decoderRoots.includes(root));
// Some Linux distributions install python3 without a python alias. Never
// substitute another interpreter for an explicit PYTHON or a failing script.
const python =
  process.env.PYTHON ?? (spawnSync("python", ["--version"]).error?.code === "ENOENT" ? "python3" : "python");
function validateWorkerMappings(compose, expected) {
  for (const name of ["preparation-tools", "preparation-worker", "hearalong-arr-controller"]) {
    const worker = compose.services[name];
    assert.equal(
      worker.environment.HEARALONG_PREPARATION_MAPPINGS,
      compose.services.hearalong.environment.HEARALONG_PREPARATION_MAPPINGS,
    );
    const result = spawnSync(
      python,
      [
        "-c",
        "import json, prepare; print(json.dumps([[m.media_type, m.primary_canonical.as_posix(), m.companion_canonical.as_posix(), m.companion_root.as_posix()] for m in prepare.MAPPINGS]))",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, ...worker.environment, PYTHONPATH: "ops/preparation", PYTHONDONTWRITEBYTECODE: "1" },
      },
    );
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.deepEqual(JSON.parse(result.stdout).sort(), expected.toSorted(), name);
  }
}

const splitMappings = [
  ["movie", values.PROVIDER_MOVIES_PATH, "/companion-movies", "/companion-movies"],
  ["series", values.PROVIDER_TV_PATH, "/companion-tv", "/companion-tv"],
];
validateWorkerMappings(base, [["movie", "/media", "/media-companion", "/media-companion"]]);
validateWorkerMappings(resolveWithEnvironment({ PROVIDER_MEDIA_PATH: "/library" }), [
  ["movie", "/library", "/media-companion", "/media-companion"],
]);
validateWorkerMappings(split, splitMappings);

const pinned = resolve(
  "split-libraries",
  "external-arr-network",
  "pinned-images",
  "pinned-worker",
  "pinned-controller",
);
validateWorkerMappings(pinned, splitMappings);
for (const [name, service] of Object.entries(pinned.services)) {
  const part = name.startsWith("preparation-") ? "worker" : name.endsWith("controller") ? "controller" : "app";
  assert.equal(service.image, fakeImage(part));
  assert.equal(service.pull_policy, "never");
  assert.equal(service.build, undefined);
}
const variants = [
  [[], [], ["hearalong", "hearalong-decoder"]],
  [["--preparation"], ["HEARALONG_WORKER_IMAGE"], ["hearalong", "hearalong-decoder", "preparation-worker"]],
  [["--controller"], ["HEARALONG_CONTROLLER_IMAGE"], ["hearalong", "hearalong-decoder", "hearalong-arr-controller"]],
];
for (const [args, variables, services] of variants) {
  const env = { ...process.env, ...values };
  for (const key of ["HEARALONG_WORKER_IMAGE", "HEARALONG_CONTROLLER_IMAGE"]) {
    if (!variables.includes(key)) delete env[key];
  }
  const preflight = input =>
    spawnSync(
      process.execPath,
      ["scripts/release/pinned-compose.mjs", "--check", "--env-file", ".env.example", ...args],
      { encoding: "utf8", env: input },
    );
  requirePinnedImages(pinned, services);
  assert.equal(preflight(env).status, 0);
  for (const key of ["HEARALONG_APP_IMAGE", ...variables]) {
    const missing = { ...env };
    delete missing[key];
    assert.equal(preflight(missing).status, 1, `missing ${key}`);
    assert.equal(preflight({ ...env, [key]: `example.invalid/hearalong:${version}` }).status, 1, `mutable ${key}`);
  }
}
checkCustomEnvironment(fakeImage("app"));
console.log(
  "Compose examples resolve with read-only media mounts, isolated workers, pinned images and a custom environment file.",
);
