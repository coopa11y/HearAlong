import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import { relative } from "node:path";

const [mode, ...paths] = process.argv.slice(2);
const scripts = globSync("**/*.sh", {
  exclude: ["**/node_modules/**", "**/dist/**", "**/coverage/**", "vendor/**"],
}).sort();
const files = paths.length ? paths.map(file => relative(process.cwd(), file)) : scripts;
if (!files.length || files.some(file => !scripts.includes(file))) throw new Error("Select maintained shell scripts.");
if (!["lint", "check", "write"].includes(mode)) throw new Error("Choose lint, check or write.");
const command = mode === "lint" ? "shellcheck" : "shfmt";
const options = mode === "lint" ? [] : ["-i", "2", "-ci", "-bn", mode === "write" ? "-w" : "-d"];
const result = spawnSync(command, [...options, "--", ...files], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
