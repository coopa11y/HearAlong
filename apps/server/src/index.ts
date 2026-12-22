import { createApp } from "./app.js";
import { config } from "./config.js";

const app = await createApp();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void app.close().catch(() => {
      process.exitCode = 1;
    });
  });
}
await app.listen({ port: config.port, host: config.host });
