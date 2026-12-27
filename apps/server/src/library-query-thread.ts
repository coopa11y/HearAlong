import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { LibraryQueries, type LibraryFilters, type QueryScope } from "./library-query.js";

const port = parentPort;
if (!port) throw new Error("Catalog query threads must be launched by the app.");
const db = new DatabaseSync(String(workerData), { readOnly: true });
db.exec("PRAGMA busy_timeout=1000");
const queries = new LibraryQueries(db, true);
let version: unknown;
port.on(
  "message",
  ({ id, filters, scope, source }: { id: number; filters: LibraryFilters; scope?: QueryScope; source: string }) => {
    db.exec("BEGIN");
    try {
      const generation = db.prepare("SELECT value FROM library_meta WHERE key='authorizationSource'").get()?.value;
      // This token and the rows must come from the same SQLite snapshot.
      const current = String(
        db.prepare("SELECT value FROM library_meta WHERE key='catalogRevision'").get()?.value ?? "initial",
      );
      if (version !== current) queries.invalidateFacets();
      version = current;
      const data = generation === source ? { ...queries.page(filters, scope), catalogRevision: current } : null;
      db.exec("COMMIT");
      port.postMessage({ id, data });
    } catch {
      db.exec("ROLLBACK");
      port.postMessage({ id, error: true });
    }
  },
);
