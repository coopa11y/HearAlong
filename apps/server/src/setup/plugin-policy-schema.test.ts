import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPluginPolicy } from "./plugin-policy-file.js";

it("accepts and rejects the same plugin policy fixtures as the Python services", async () => {
  const cases: { name: string; valid: boolean; policy?: unknown; raw?: string; base64?: string }[] = JSON.parse(
    await readFile(new URL("../../../../test/fixtures/plugin-policy-cases.json", import.meta.url), "utf8"),
  );
  const directory = await mkdtemp(join(tmpdir(), "hearalong-policy-contract-"));
  try {
    const filename = join(directory, "plugins.json");
    for (const item of cases) {
      const payload = item.base64 ? Buffer.from(item.base64, "base64") : (item.raw ?? JSON.stringify(item.policy));
      await writeFile(filename, payload);
      const result = await readPluginPolicy(filename);
      expect(result !== null, item.name).toBe(item.valid);
      if (result) expect(Object.keys(result.enabled).sort(), item.name).toEqual(["arr", "preparation"]);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
