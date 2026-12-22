import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { inspectRelease } from "./image-release.mjs";

export function requirePinnedImages(compose, services) {
  for (const name of services) {
    const service = compose.services?.[name];
    if (
      !service ||
      !/^[a-z0-9][a-z0-9._:/-]+@sha256:[a-f0-9]{64}$/.test(service.image ?? "") ||
      service.build ||
      service.pull_policy !== "never"
    ) {
      throw new Error(`${name} requires a reviewed image@sha256 digest, no build, and pull_policy: never.`);
    }
  }
}

export function composeEnvironment(file, inherited = process.env) {
  const envFile = file ? resolve(file) : undefined;
  return { envFile, env: { ...inherited, HEARALONG_SELECTED_ENV_FILE: envFile } };
}

function start() {
  const { values: args } = parseArgs({
    options: {
      check: { type: "boolean" },
      preparation: { type: "boolean" },
      controller: { type: "boolean" },
      "project-name": { type: "string" },
      "env-file": { type: "string" },
      "compose-file": { type: "string", multiple: true },
    },
  });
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
  const rendered = spawnSync("docker", [...compose, "config", "--format", "json"], {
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
  requirePinnedImages(configuration, included);
  if (args.check) {
    console.log(`Verified digest pins for ${[...included].join(", ")}.`);
    return;
  }
  inspectRelease(services.map(name => configuration.services[name].image));
  const run = spawnSync("docker", [...compose, "up", "-d", "--no-build", ...services], { env, stdio: "inherit" });
  if (run.error || run.status !== 0)
    throw new Error("Could not start the pinned services. Confirm the exact images are available locally.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    start();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
