import { pathToFileURL } from "node:url";

const roles = ["app", "worker", "controller"];
const legacy = { app: "hearalong", worker: "hearalong-worker", controller: "hearalong-controller" };
const namespacePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const packagePattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const fullPin = /^ghcr\.io\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:[._-][a-z0-9]+)*)@(sha256:[a-f0-9]{64})$/;

function readVisibility(env) {
  if (env.HEARALONG_REPOSITORY_PRIVATE === "true") return true;
  if (env.HEARALONG_REPOSITORY_PRIVATE === "false") return false;
  throw new Error("Repository visibility must be stated explicitly.");
}

function isValid(pattern, value) {
  return typeof value === "string" && value === value.trim() && pattern.test(value);
}

function rejectLegacyNameForPublic(name, isPrivate) {
  if (!isPrivate && Object.values(legacy).includes(name)) {
    throw new Error("Public workflows must not use the legacy private image package names.");
  }
}

function distinctImages(entries) {
  if (new Set(entries.map(([, image]) => image.split("@")[0])).size !== roles.length) {
    throw new Error("App, worker, and controller must use three distinct image packages.");
  }
  return Object.fromEntries(entries);
}

export function resolveReleaseImages(env) {
  const isPrivate = readVisibility(env);
  if (!isPrivate && env.HEARALONG_PUBLISH_IMAGES !== "true") {
    throw new Error("Public release publishing is not enabled. Set HEARALONG_PUBLISH_IMAGES=true to opt in.");
  }
  const namespace = env.HEARALONG_IMAGE_NAMESPACE || env.GITHUB_REPOSITORY_OWNER?.toLowerCase();
  if (!isValid(namespacePattern, namespace))
    throw new Error("Set HEARALONG_IMAGE_NAMESPACE to a lowercase GitHub account or organization name.");
  return distinctImages(
    roles.map(role => {
      const key = `HEARALONG_${role.toUpperCase()}_IMAGE_NAME`;
      const name = env[key] || (isPrivate ? legacy[role] : undefined);
      if (!isValid(packagePattern, name)) throw new Error(`Set ${key} to an untagged lowercase GHCR package name.`);
      rejectLegacyNameForPublic(name, isPrivate);
      return [role, `ghcr.io/${namespace}/${name}`];
    }),
  );
}

export function resolveDeployedImages(env) {
  const isPrivate = readVisibility(env);
  const pins = roles.map(role => env[`HEARALONG_DEPLOYED_${role.toUpperCase()}_IMAGE`]);
  if (pins.some(Boolean) || !isPrivate) {
    return distinctImages(
      roles.map((role, index) => {
        const value = pins[index];
        const match = isValid(fullPin, value) ? fullPin.exec(value) : null;
        if (!match)
          throw new Error(
            `Set HEARALONG_DEPLOYED_${role.toUpperCase()}_IMAGE to its exact ghcr.io image@sha256 digest reference.`,
          );
        rejectLegacyNameForPublic(match[2], isPrivate);
        return [role, value];
      }),
    );
  }
  const targets = resolveReleaseImages(env);
  return distinctImages(
    roles.map(role => {
      const key = `HEARALONG_DEPLOYED_${role.toUpperCase()}_DIGEST`;
      const digest = env[key];
      if (!isValid(digestPattern, digest))
        throw new Error(`Set ${key} to its exact sha256 digest, or configure all three full image references.`);
      return [role, `${targets[role]}@${digest}`];
    }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const mode = process.argv[2];
    if (mode !== "publish" && mode !== "rescan") throw new Error("Use image-targets.mjs publish or rescan.");
    const images = mode === "publish" ? resolveReleaseImages(process.env) : resolveDeployedImages(process.env);
    for (const [role, image] of Object.entries(images)) console.log(`${role}=${image}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
