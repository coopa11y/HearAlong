import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as absolute } from "node:path";
import { composeEnvironment } from "./pinned-compose.mjs";

export function checkCustomEnvironment(appImage) {
  const project = mkdtempSync(join(tmpdir(), "hearalong-compose-env-"));
  try {
    mkdirSync(join(project, "examples/docker"), { recursive: true });
    for (const file of ["compose.example.yaml", "examples/docker/pinned-images.yaml"])
      copyFileSync(file, join(project, file));
    const selected = join(project, "selected.env");
    const service = join(project, "service.env");
    const inherited = { ...process.env, COMPOSE_PROFILES: "" };
    delete inherited.HEARALONG_ENV_FILE;
    const marker = "FIXTURE_HEARALONG_ENV_FILE";
    delete inherited[marker];
    const selectedContents = `HEARALONG_APP_IMAGE=${appImage}\n${marker}=selected\n`;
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
