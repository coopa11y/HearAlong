import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { parseArgs } from "node:util";

const web = new URL("../../apps/web/", import.meta.url);
const artifact = "THIRD-PARTY-NOTICES.json";
const notices = readFileSync(new URL(`dist/${artifact}`, web), "utf8");
const entries = JSON.parse(notices);
const required = ["react", "react-dom", "timing-object", "timingsrc", "@tanstack/react-query", "hls.js"];
const normalize = text => text.replaceAll("\r\n", "\n").trim();

for (const name of required) {
  const packageRoot = new URL(`node_modules/${name}/`, web);
  const { version, license } = JSON.parse(readFileSync(new URL("package.json", packageRoot), "utf8"));
  const entry = entries.find(row => row.name === name && row.version === version);
  assert.ok(entry?.text, `Missing bundled copyright notice for ${name}@${version}.`);
  assert.equal(entry.identifier, license, `License identifier differs for ${name}@${version}.`);
  const documents = readdirSync(packageRoot).filter(file => /^licen[cs]e(?:\.(?:md|txt))?$/i.test(file));
  assert.ok(
    documents.some(file => normalize(entry.text) === normalize(readFileSync(new URL(file, packageRoot), "utf8"))),
    `Bundled notice does not match the installed ${name}@${version} license text.`,
  );
}

const {
  values: { image },
} = parseArgs({ options: { image: { type: "string" } } });
if (image) {
  for (const directory of ["/app/web", "/licenses/hearalong"]) {
    const shipped = execFileSync(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "none",
        "--read-only",
        "--entrypoint",
        "/bin/cat",
        image,
        `${directory}/${artifact}`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(shipped, notices, `Notices shipped in ${directory} differ from the verified browser build.`);
  }
}
console.log(
  `Verified browser notices for ${required.length} required dependencies in ${entries.length} bundle entries${image ? " and both image paths" : ""}.`,
);
