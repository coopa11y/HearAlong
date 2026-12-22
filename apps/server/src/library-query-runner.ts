import { Worker } from "node:worker_threads";
import type { LibraryFilters, LibraryQueries, QueryScope } from "./library-query.js";
import { browseConcurrency } from "./work-limit.js";

type Page = ReturnType<LibraryQueries["page"]> & { catalogRevision: string };

export class CatalogQueryRunner {
  private worker: Worker | undefined;
  private sequence = 0;
  private readonly pending = new Map<
    number,
    { resolve: (result: Page | null) => void; reject: (reason: Error) => void }
  >();

  constructor(private readonly filename: string) {}

  private start(): Worker {
    const worker = new Worker(new URL("./library-query-thread.js", import.meta.url), { workerData: this.filename });
    worker.unref();
    worker.on("message", ({ id, data, error }: { id: number; data: Page | null; error?: boolean }) => {
      const request = this.pending.get(id);
      this.pending.delete(id);
      if (error) request?.reject(new Error("Catalog query failed."));
      else request?.resolve(data);
    });
    worker.on("error", () => this.finish(worker));
    worker.on("exit", () => this.finish(worker));
    return worker;
  }

  private finish(worker: Worker): void {
    if (this.worker !== worker) return;
    this.worker = undefined;
    for (const request of this.pending.values()) request.reject(new Error("Catalog query worker stopped."));
    this.pending.clear();
  }

  query(filters: LibraryFilters, source: string, scope?: QueryScope): Promise<Page | null> {
    if (this.pending.size >= browseConcurrency) return Promise.reject(new Error("Catalog queries are busy."));
    const worker = (this.worker ??= this.start());
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, filters, source, scope });
    });
  }

  async close(): Promise<void> {
    if (this.worker) await this.worker.terminate();
  }
}
