import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";

test("offline cache keeps only the public app shell and cannot serve private sibling pages", async () => {
  const listeners = new Map();
  const stores = new Map([
    ["hearalong-shell-v13", new Map([["/private", new Response("old")]])],
    ["sibling-cache", new Map()],
  ]);
  const offline = new Error("Fixture offline");
  let connected = true;
  const asset = "/assets/index-ABCDEFGH.js";
  const cacheApi = {
    keys: async () => [...stores.keys()],
    delete: async name => stores.delete(name),
    open: async name => {
      if (!stores.has(name)) stores.set(name, new Map());
      const bucket = stores.get(name);
      return { put: async (key, value) => bucket.set(key, value.clone()), match: async key => bucket.get(key) };
    },
  };
  runInNewContext(await readFile(new URL("../apps/web/public/service-worker.js", import.meta.url), "utf8"), {
    URL,
    Response,
    caches: cacheApi,
    self: {
      location: { origin: "https://fixture.invalid" },
      skipWaiting: async () => undefined,
      clients: { claim: async () => undefined },
      addEventListener: (name, handler) => listeners.set(name, handler),
    },
    fetch: async input => {
      if (!connected) throw offline;
      if (typeof input === "string" && input === "/") {
        return new Response(`<script src="${asset}"></script>`, { headers: { "Content-Type": "text/html" } });
      }
      if (input === "/hearalong-180.png")
        return new Response("private fixture", { headers: { "Cache-Control": "private, no-store" } });
      return new Response("public fixture");
    },
  });
  const lifecycle = name =>
    new Promise((resolve, reject) => listeners.get(name)({ waitUntil: work => work.then(resolve, reject) }));
  await lifecycle("install");
  await lifecycle("activate");
  assert.ok(stores.has("sibling-cache"));
  assert.equal(stores.has("hearalong-shell-v13"), false);
  let activeCache;
  listeners.get("message")({
    data: "hearalong-shell-cache",
    ports: [
      {
        postMessage: name => {
          activeCache = name;
        },
      },
    ],
  });
  assert.match(activeCache, /^hearalong-shell-v\d+$/);
  const shell = stores.get(activeCache);
  assert.ok(shell?.has("/") && shell.has(asset));
  assert.equal(shell.has("/hearalong-180.png"), false);
  let intercepted;
  const visit = (url, mode) => {
    intercepted = undefined;
    listeners.get("fetch")({
      request: { method: "GET", url: "https://fixture.invalid" + url, mode },
      respondWith: value => {
        intercepted = value;
      },
    });
    return intercepted;
  };
  connected = false;
  assert.equal(visit("/private", "navigate"), undefined);
  assert.match(await (await visit("/", "navigate")).text(), new RegExp(asset));
  assert.equal((await visit("/hearalong-180.png", "no-cors")).status, 503);
});
