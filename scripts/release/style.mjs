import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const fingerprints = JSON.parse(readFileSync(new URL("./style-debt.json", import.meta.url), "utf8"));
const legacy = Object.fromEntries(fingerprints.map(([sha256, file]) => [file, sha256]));
const sources = "{apps,packages,scripts,test,ops/preparation,vendor/companion-engine}/**/*.{ts,tsx,js,mjs,css,py}";
const exclude = [
  "**/node_modules/**",
  "**/dist/**",
  "**/coverage/**",
  "**/.docs-dev/**",
  "**/playwright-report/**",
  "**/test-results/**",
  "apps/web/vite.config.d.ts",
  "apps/web/vite.config.js",
];

// A legacy exception is for one exact LF-normalized file, not its path or future edits.
// This works on Git-less archives and checks untracked additions in the lab too.
export function pendingStyle(files, debt, read) {
  return files.filter(file => {
    if (!Object.hasOwn(debt, file)) return true;
    return createHash("sha256").update(read(file).replaceAll("\r\n", "\n")).digest("hex") !== debt[file];
  });
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = 1;
}

function ruff(args, files) {
  if (!files.length) return;
  const options = [...args, "--no-cache", "--config", "scripts/release/schedule-ruff.toml", ...files];
  if (process.env.RUFF_BIN) run(process.env.RUFF_BIN, options);
  else run("python", ["-m", "ruff", ...options]);
}

function check(mode) {
  if (!["check", "write", "lint"].includes(mode)) throw new Error("Choose check, write or lint.");
  const files = globSync(sources, { exclude })
    .map(file => file.replaceAll("\\", "/"))
    .sort();
  if (!files.length) throw new Error("Run style checks from the project root.");
  const selected = pendingStyle(files, legacy, file => readFileSync(file, "utf8"));
  const python = selected.filter(file => file.endsWith(".py"));
  const web = selected.filter(file => !file.endsWith(".py"));
  console.log(
    "Checking",
    web.length,
    "web and script files and",
    python.length,
    "Python files;",
    files.length - selected.length,
    "unchanged legacy files.",
  );
  if (mode === "lint") return ruff(["check"], python);
  const flags = ["--print-width", "120", "--arrow-parens", "avoid", "--end-of-line", "lf"];
  if (!process.env.npm_execpath) throw new Error("Run formatting via pnpm.");
  const pnpm = process.env.npm_execpath;
  const args = ["dlx", "prettier@3.10.3", ...flags, mode === "write" ? "--write" : "--check", ...web];
  if (web.length) {
    if (/\.[cm]?js$/i.test(pnpm)) run(process.execPath, [pnpm, ...args]);
    else run(pnpm, args);
  }
  ruff(mode === "write" ? ["format"] : ["format", "--check"], python);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) check(process.argv[2]);
