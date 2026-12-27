import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as absolute } from "node:path";
import { composeEnvironment, requirePinnedImages } from "./pinned-compose.mjs";

export function withManifest(manifest, check) {
  const directory = mkdtempSync(join(tmpdir(), "hearalong-manifest-"));
  try {
    const file = join(directory, "release.json");
    writeFileSync(file, JSON.stringify(manifest));
    check(file);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function checkPinnedVariants(pinned, manifest, values) {
  const variants = [
    [[], [], ["hearalong", "hearalong-decoder"]],
    [["--preparation"], ["HEARALONG_WORKER_IMAGE"], ["hearalong", "hearalong-decoder", "preparation-worker"]],
    [["--controller"], ["HEARALONG_CONTROLLER_IMAGE"], ["hearalong", "hearalong-decoder", "hearalong-arr-controller"]],
    [
      ["--preparation", "--controller", "--compose-file", "examples/docker/split-libraries.yaml"],
      ["HEARALONG_WORKER_IMAGE", "HEARALONG_CONTROLLER_IMAGE"],
      ["hearalong", "hearalong-decoder", "preparation-worker", "hearalong-arr-controller"],
    ],
  ];
  withManifest(manifest, file => {
    for (const [args, variables, services] of variants) {
      const env = { ...process.env, ...values };
      for (const key of ["HEARALONG_WORKER_IMAGE", "HEARALONG_CONTROLLER_IMAGE"]) {
        if (!variables.includes(key)) delete env[key];
      }
      const preflight = input =>
        spawnSync(
          process.execPath,
          ["scripts/release/pinned-compose.mjs", "--check", "--manifest", file, "--env-file", ".env.example", ...args],
          { encoding: "utf8", env: input },
        );
      requirePinnedImages(pinned, services, manifest);
      const valid = preflight(env);
      assert.equal(valid.status, 0, valid.stderr);
      for (const key of ["HEARALONG_APP_IMAGE", ...variables]) {
        const missing = { ...env };
        delete missing[key];
        assert.equal(preflight(missing).status, 1, `missing ${key}`);
        assert.equal(
          preflight({ ...env, [key]: `example.invalid/hearalong:${manifest.version}` }).status,
          1,
          `mutable ${key}`,
        );
        const wrongRole = key === "HEARALONG_WORKER_IMAGE" ? "controller" : "worker";
        assert.equal(preflight({ ...env, [key]: manifest[wrongRole].image }).status, 1, `swapped ${key}`);
      }
    }
  });
}

export function checkCustomEnvironment(manifest) {
  const project = mkdtempSync(join(tmpdir(), "hearalong-compose-env-"));
  try {
    mkdirSync(join(project, "examples/docker"), { recursive: true });
    for (const file of ["compose.example.yaml", "examples/docker/pinned-images.yaml"])
      copyFileSync(file, join(project, file));
    const selected = join(project, "selected.env");
    const service = join(project, "service.env");
    const inherited = { ...process.env, COMPOSE_PROFILES: "" };
    delete inherited.HEARALONG_ENV_FILE;
    delete inherited.HEARALONG_APP_IMAGE;
    const marker = "FIXTURE_HEARALONG_ENV_FILE";
    delete inherited[marker];
    writeFileSync(join(project, "image-pins.json"), JSON.stringify(manifest));
    const selectedContents = `HEARALONG_APP_IMAGE=${manifest.app.image}\n${marker}=selected\n`;
    writeFileSync(service, `${marker}=service\n`);
    const run = (command, args, env) => spawnSync(command, args, { cwd: project, env, encoding: "utf8" });
    for (const useOverride of [false, true]) {
      // There is deliberately no .env in this project; the override is read
      // from the selected file just as it is in an operator's deployment.
      writeFileSync(
        selected,
        selectedContents + (useOverride ? `HEARALONG_ENV_FILE=${JSON.stringify(service.replaceAll("\\", "/"))}\n` : ""),
      );
      const check = run(
        process.execPath,
        [absolute("scripts/release/pinned-compose.mjs"), "--env-file", selected, "--check"],
        inherited,
      );
      assert.equal(check.status, 0, check.stderr);
      const { env, envFile } = composeEnvironment(selected, inherited);
      const config = run(
        "docker",
        [
          "compose",
          "--env-file",
          envFile,
          "-f",
          "compose.example.yaml",
          "-f",
          "examples/docker/pinned-images.yaml",
          "config",
          "--format",
          "json",
        ],
        env,
      );
      assert.equal(config.status, 0, config.stderr);
      assert.equal(
        JSON.parse(config.stdout).services.hearalong.environment[marker],
        useOverride ? "service" : "selected",
      );
    }
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}
