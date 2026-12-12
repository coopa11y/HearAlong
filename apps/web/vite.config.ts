import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";

const packageJson = JSON.parse(readFileSync(new globalThis.URL("./package.json", import.meta.url), "utf8")) as { version: string };

function documentationPreview(): Plugin {
  return { name: "hearalong-documentation-preview", configureServer(server) {
    server.middlewares.use("/docs", (request, response, next) => {
      const file = new globalThis.URL(request.url ?? "/", "http://localhost").pathname.slice(1) || "index.html";
      if (!/^(?:downloads\/)?[a-zA-Z0-9.-]+\.(?:html|css|js|json|yaml|txt)$/.test(file)) return next();
      const type = file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : file.endsWith(".js") ? "text/javascript"
        : file.endsWith(".json") ? "application/json" : "text/plain";
      void readFile(new globalThis.URL(`./.docs-dev/${file}`, import.meta.url)).then(body => {
        response.writeHead(200, { "Content-Type": `${type}; charset=utf-8` });
        response.end(body);
      }, () => { response.writeHead(404).end(); });
    });
  } };
}

export default defineConfig({
  plugins: [react(), documentationPreview()],
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:3000",
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    license: { fileName: "THIRD-PARTY-NOTICES.json" },
    rolldownOptions: { output: { postBanner: "/* Bundled dependency notices: /THIRD-PARTY-NOTICES.json */" } },
  },
});
