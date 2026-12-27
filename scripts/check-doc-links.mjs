import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const skippedDirectories = new Set([
  ".git",
  "node_modules",
  "dist",
  "coverage",
  "data",
  "artifacts",
  ".deploy",
  ".test-runtime",
]);

async function markdownFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && skippedDirectories.has(entry.name)) continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await markdownFiles(fullPath)));
    else if (entry.name.endsWith(".md")) files.push(fullPath);
  }
  return files;
}

function prose(markdown) {
  let fence;
  return markdown
    .split(/\r?\n/)
    .filter(line => {
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
        return false;
      }
      return !fence;
    })
    .join("\n");
}

function localTargets(markdown) {
  const targets = [];
  const expression = /\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const match of markdown.matchAll(expression)) {
    const raw = match[1].trim().replace(/^<|>$/g, "");
    if (!raw || raw.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(raw)) continue;
    targets.push(raw);
  }
  return targets;
}

function headingAnchors(markdown) {
  const anchors = new Set();
  for (const [_, heading] of markdown.matchAll(/^ {0,3}#{1,6}\s+(.+)$/gm)) {
    const slug = heading
      .replace(/\s+#+\s*$/, "")
      .trim()
      .toLowerCase()
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
      .replace(/ /g, "-");
    let anchor = slug;
    for (let index = 1; anchors.has(anchor); index++) anchor = `${slug}-${index}`;
    anchors.add(anchor);
  }
  for (const [_, id] of markdown.matchAll(/\b(?:id|name)=["']([^"'\s]+)["']/g)) anchors.add(id);
  return anchors;
}

const cachedAnchors = new Map();
async function validateTarget(filename, target) {
  const [pathname, fragment] = target.split("#", 2);
  const decoded = decodeURIComponent(pathname.split("?", 1)[0]);
  let resolved = !decoded
    ? filename
    : decoded.startsWith("/")
      ? path.join(root, decoded)
      : path.resolve(path.dirname(filename), decoded);
  if ((await stat(resolved)).isDirectory() && fragment) resolved = path.join(resolved, "README.md");
  if (!fragment || !resolved.endsWith(".md")) return;
  if (!cachedAnchors.has(resolved))
    cachedAnchors.set(resolved, headingAnchors(prose(await readFile(resolved, "utf8"))));
  if (!cachedAnchors.get(resolved).has(decodeURIComponent(fragment))) throw new Error("missing Markdown anchor");
}

const failures = [];
for (const filename of await markdownFiles(root)) {
  const markdown = prose(await readFile(filename, "utf8"));
  for (const target of localTargets(markdown)) {
    try {
      await validateTarget(filename, target);
    } catch {
      failures.push(`${path.relative(root, filename)} -> ${target}`);
    }
  }
}

if (failures.length > 0) {
  console.error("Broken local documentation links:\n" + failures.map(failure => `- ${failure}`).join("\n"));
  process.exitCode = 1;
} else {
  console.log("All local documentation links resolve.");
}
