import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const versionLabel = "org.opencontainers.image.version";
const revisionLabel = "org.opencontainers.image.revision";
const sourceLabel = "org.opencontainers.image.source";
const buildLabel = "io.hearalong.build";
const releasesWithoutBuildLabel = new Set(["1.0.0", "1.1.0"]);
const releaseVersion = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const commit = /^[a-f0-9]{40}$/;

export function isRelease(version, revision) {
  return (
    typeof version === "string" && releaseVersion.test(version) && typeof revision === "string" && commit.test(revision)
  );
}

export function requireMatchingRelease(images, expected = {}) {
  if (!images.length) throw new Error("No HearAlong images to verify.");
  const build = expected.build ?? images[0].labels?.[buildLabel];
  const matched = {
    version: expected.version ?? images[0].labels?.[versionLabel],
    revision: expected.revision ?? images[0].labels?.[revisionLabel],
  };
  for (const { image, labels } of images) {
    if (
      !isRelease(matched.version, matched.revision) ||
      labels?.[versionLabel] !== matched.version ||
      labels?.[revisionLabel] !== matched.revision
    ) {
      throw new Error(
        `${image} does not match the HearAlong release version and source commit. Use the images from one tested build.`,
      );
    }
    if (expected.source && labels?.[sourceLabel] !== expected.source) {
      throw new Error(`${image} does not point to the repository that built this release.`);
    }
    if (labels?.[buildLabel] !== build) {
      throw new Error(`${image} belongs to a different build. Pull the exact images from one image-pins.json.`);
    }
    // Only the original tagged releases predate the build label. Never infer
    // that a newer set is safe just because every image omits the same label.
    if (build === undefined && releasesWithoutBuildLabel.has(matched.version)) continue;
    if (typeof build !== "string" || !build.trim()) {
      throw new Error(`${image} is missing its ${buildLabel} label. Pull the exact images from one image-pins.json.`);
    }
  }
  return matched;
}

export function inspectRelease(images, expected, run = spawnSync) {
  const unique = [...new Set(images)];
  const labels = unique.map(image => {
    const result = run("docker", ["image", "inspect", "--format", "{{json .Config.Labels}}", image], {
      encoding: "utf8",
      timeout: 15_000,
    });
    if (result.error || result.status !== 0)
      throw new Error(`${image} is not available locally. Pull its exact digest first.`);
    return { image, labels: JSON.parse(result.stdout) };
  });
  return requireMatchingRelease(labels, expected);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { version, revision } = inspectRelease(process.argv.slice(2), {
      version: process.env.EXPECTED_VERSION,
      revision: process.env.EXPECTED_REVISION,
      source: process.env.EXPECTED_SOURCE,
      build: process.env.EXPECTED_BUILD,
    });
    console.log(`Verified HearAlong ${version} images at ${revision}.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
