import { ProviderHttpError, ProviderResponseTooLarge } from "./emby-connection.js";

const maxItems = 100_000;
const maxBytes = 96 * 1024 * 1024;

export class LibraryLimitError extends Error {
  constructor(readonly limit: "items" | "bytes") {
    super(limit === "items" ? "Library exceeds 100,000 items." : "Library metadata exceeds 96 MiB.");
  }
}

/** A single refresh budget covers every section of the same library. */
export function libraryBudget() {
  return { signal: AbortSignal.timeout(60_000), count: 0, bytes: 0 };
}

interface Page<Row> {
  rows: Row[] | undefined;
  total: number | undefined;
  offset: number | undefined;
}

interface PageReader<Row> {
  budget: ReturnType<typeof libraryBudget>;
  limit: number;
  read: (offset: number, limit: number, signal: AbortSignal) => Promise<Page<Row>>;
  accept: (rows: Row[]) => void;
}

/** Do not stage or publish the collected rows until all pages are proven complete. */
export async function readLibraryPages<Row>({ budget, limit, read, accept }: PageReader<Row>): Promise<void> {
  let offset = 0;
  let expected: number | undefined;
  for (;;) {
    budget.signal.throwIfAborted();
    let page: Page<Row>;
    try {
      page = await read(offset, limit, AbortSignal.any([budget.signal, AbortSignal.timeout(10_000)]));
    } catch (error) {
      budget.signal.throwIfAborted();
      const oversized =
        error instanceof ProviderResponseTooLarge || (error instanceof ProviderHttpError && error.status === 413);
      if (!oversized || limit === 1) throw error;
      limit = Math.floor(limit / 2);
      continue;
    }
    const { rows, total } = page;
    if (!Array.isArray(rows) || rows.length > limit || (page.offset !== undefined && page.offset !== offset)) {
      throw new Error("Media server returned an invalid library page. Check paging support and retry the refresh.");
    }
    const end = offset + rows.length;
    if (total !== undefined && total > maxItems) throw new LibraryLimitError("items");
    if ((offset > 0 && total !== expected) || (total !== undefined && (!Number.isSafeInteger(total) || total < end))) {
      throw new Error("Media library returned an inconsistent or unsupported item count. Retry the refresh.");
    }
    expected = total;
    budget.count += rows.length;
    budget.bytes += Buffer.byteLength(JSON.stringify(rows));
    if (budget.count > maxItems) throw new LibraryLimitError("items");
    if (budget.bytes > maxBytes) throw new LibraryLimitError("bytes");
    accept(rows);
    budget.signal.throwIfAborted();
    // A short page can be a provider-imposed cap, not the end of the catalog.
    if (total === undefined ? rows.length === 0 : end === total) return;
    if (!rows.length) throw new Error("Media server returned an incomplete library. Retry the refresh.");
    offset = end;
  }
}
