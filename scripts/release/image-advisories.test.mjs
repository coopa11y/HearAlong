import test from "node:test";
import assert from "node:assert/strict";
import { validateInventory } from "./image-advisories.mjs";

const image = "hearalong:test";
const report = {
  SchemaVersion: 2,
  ArtifactType: "container_image",
  ArtifactName: image,
  Metadata: { OS: { Family: "alpine" } },
  Results: [{ Class: "os-pkgs", Type: "alpine", Target: image }],
};

test("only a complete and clean inventory passes the severity gate", () => {
  assert.equal(validateInventory(report, image).serious, false);
  assert.equal(
    validateInventory(
      {
        ...report,
        Results: [{ ...report.Results[0], Vulnerabilities: [{ Severity: "HIGH", VulnerabilityID: "SYNTHETIC-1" }] }],
      },
      image,
    ).serious,
    true,
  );
  for (const invalid of [
    { ...report, Results: undefined },
    { ...report, Results: [] },
    { ...report, Results: [{ Class: "lang-pkgs", Type: "node-pkg", Target: image }] },
    { ...report, ArtifactName: "other:test" },
  ]) {
    assert.throws(() => validateInventory(invalid, image), /complete/);
  }
});

test("the worker must report its Wolfi packages rather than Alpine or only Python packages", () => {
  const worker = {
    ...report,
    Metadata: { OS: { Family: "wolfi" } },
    Results: [{ Class: "os-pkgs", Type: "wolfi", Target: "worker (wolfi)" }],
  };
  assert.equal(validateInventory(worker, image, "wolfi").serious, false);
  assert.throws(() => validateInventory(report, image, "wolfi"), /complete wolfi/);
  assert.throws(
    () =>
      validateInventory(
        { ...worker, Results: [{ Class: "lang-pkgs", Type: "python-pkg", Target: "worker" }] },
        image,
        "wolfi",
      ),
    /complete wolfi/,
  );
});
