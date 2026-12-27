import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { inspectRelease, isRelease } from "./image-release.mjs";

const pin = /^[a-z0-9][a-z0-9._:/-]+@sha256:([a-f0-9]{64})$/;
const roles = new Map([
  ["hearalong", "app"],
  ["hearalong-decoder", "app"],
  ["preparation-tools", "worker"],
  ["preparation-worker", "worker"],
  ["hearalong-arr-controller", "controller"],
]);

function readManifest(file = "image-pins.json") {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read ${file}. Supply the reviewed release's image-pins.json with --manifest.`, {
      cause: error,
    });
  }
}

function requireManifest(manifest) {
  if (!isRelease(manifest?.version, manifest?.commit)) {
    throw new Error("The release manifest must include the release version and source commit.");
  }
  const digests = new Set();
  for (const role of new Set(roles.values())) {
    const entry = manifest[role];
    const digest = typeof entry?.image === "string" && pin.exec(entry.image)?.[1];
    if (!digest || digests.has(digest) || entry.version !== manifest.version) {
      throw new Error(`Invalid ${role} in release manifest. Use the complete image-pins.json from one release.`);
    }
    digests.add(digest);
  }
}

export function requirePinnedImages(compose, services, manifest) {
  requireManifest(manifest);
  for (const name of services) {
    const service = compose.services?.[name];
    if (!service || !pin.test(service.image ?? "") || service.build || service.pull_policy !== "never") {
      throw new Error(`${name} requires a reviewed image@sha256 digest, no build, and pull_policy: never.`);
    }
    const role = roles.get(name);
    if (!role) throw new Error(`Manage ${name} separately. It is not part of the HearAlong release manifest.`);
    if (service.image !== manifest[role].image) {
      throw new Error(`${name} must use the exact ${role} image from image-pins.json. Check the selected env file.`);
    }
  }
}

export function requireActivePlugins(project, services, running) {
  if (running.includes("preparation-tools")) {
    throw new Error(`Wait for the manual preparation job in ${project} to finish before upgrading.`);
  }
  for (const [name, flag] of [
    ["preparation-worker", "--preparation"],
    ["hearalong-arr-controller", "--controller"],
  ]) {
    if (running.includes(name) && !services.includes(name)) {
      throw new Error(`${name} is running in ${project}. Include ${flag} or intentionally stop it before upgrading.`);
    }
  }
}

function runningServices(project, run) {
  if (!project) throw new Error("Cannot determine the Compose project. Set --project-name.");
  // Query the whole project, even when a profile is missing from this invocation.
  const result = run(
    "docker",
    [
      "ps",
      "--filter",
      `label=com.docker.compose.project=${project}`,
      "--format",
      '{{.Label "com.docker.compose.service"}}',
    ],
    { encoding: "utf8", timeout: 15_000 },
  );
  if (result.error || result.status !== 0) {
    throw new Error(`Cannot list active services for ${project}. Check Docker access before upgrading.`);
  }
  return result.stdout.trim().split(/\r?\n/);
}

export function composeEnvironment(file, inherited = process.env) {
  const envFile = file ? resolve(file) : undefined;
  return { envFile, env: { ...inherited, HEARALONG_SELECTED_ENV_FILE: envFile } };
}

export function startPinnedCompose(argv, run = spawnSync) {
  const { values: args } = parseArgs({
    args: argv,
    options: {
      check: { type: "boolean" },
      preflight: { type: "boolean" },
      manifest: { type: "string" },
      preparation: { type: "boolean" },
      controller: { type: "boolean" },
      "project-name": { type: "string" },
      "env-file": { type: "string" },
      "compose-file": { type: "string", multiple: true },
    },
  });
  if (args.check && args.preflight) throw new Error("Choose offline --check or host --preflight, not both.");
  const manifest = readManifest(args.manifest);
  const { envFile, env } = composeEnvironment(args["env-file"]);
  const compose = [
    "compose",
    ...(args["project-name"] ? ["--project-name", args["project-name"]] : []),
    ...(envFile ? ["--env-file", envFile] : []),
    "-f",
    "compose.example.yaml",
    ...(args["compose-file"] ?? []).flatMap(file => ["-f", file]),
    "-f",
    "examples/docker/pinned-images.yaml",
  ];
  const services = ["hearalong", "hearalong-decoder"];
  if (args.preparation) {
    compose.push("-f", "examples/docker/pinned-worker.yaml", "--profile", "media-preparation");
    services.push("preparation-worker");
  }
  if (args.controller) {
    compose.push("-f", "examples/docker/pinned-controller.yaml", "--profile", "arr-automation");
    services.push("hearalong-arr-controller");
  }
  const rendered = run("docker", [...compose, "config", "--format", "json"], {
    env,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  if (rendered.error || rendered.status !== 0)
    throw new Error("Compose configuration did not resolve. Check the required image pins and Compose files.");
  const configuration = JSON.parse(rendered.stdout);
  // Also verify any service that an operator's override added as a dependency.
  const included = new Set(services);
  for (const name of included)
    for (const dependency of Object.keys(configuration.services?.[name]?.depends_on ?? {})) included.add(dependency);
  requirePinnedImages(configuration, included, manifest);
  if (args.check) {
    console.log(`Verified manifest pins for ${[...included].join(", ")}. Run --preflight on the deployment host.`);
    return;
  }
  inspectRelease(
    [...included].map(name => configuration.services[name].image),
    { version: manifest.version, revision: manifest.commit },
    run,
  );
  requireActivePlugins(configuration.name, services, runningServices(configuration.name, run));
  if (args.preflight) {
    console.log(`Verified local images and active services for ${configuration.name}. No services changed.`);
    return;
  }
  const result = run("docker", [...compose, "up", "-d", "--no-build", ...services], { env, stdio: "inherit" });
  if (result.error || result.status !== 0)
    throw new Error("Could not start the pinned services. Confirm the exact images are available locally.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    startPinnedCompose(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
