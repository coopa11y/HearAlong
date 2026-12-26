import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useScanPolling } from "./useScanPolling.js";
import type { LibraryResponse } from "@hearalong/shared";
import { libraryApi } from "../api/libraryApi.js";
import { SetupRequestError } from "../api/settingsRequest.js";
import type { BrowseMemory, BrowseWindow } from "./useBrowseMemory.js";

function browseFailure(reason: unknown) {
  if (reason instanceof SetupRequestError && reason.code === "invalid_response")
    return "Incomplete library data. Retry the search. If this continues, check the server version.";
  return reason instanceof Error ? reason.message : "HearAlong could not load the library.";
}

type Snapshot = LibraryResponse & { updatesPending?: boolean };

// A scan samples page one. Never replace a reader's larger window with that sample,
// and never merge rows across an authorization change or a reordered catalog.
function scanSnapshot(current: Snapshot, incoming: LibraryResponse): Snapshot {
  if (incoming.scopeRevision !== current.scopeRevision || current.items.length === 0) return incoming;
  const reordered =
    current.updatesPending ||
    current.catalogRevision !== incoming.catalogRevision ||
    current.total !== incoming.total ||
    incoming.items.some((item, index) => item.id !== current.items[index]?.id);
  if (reordered) return { ...current, scanning: incoming.scanning, updatesPending: true, hasMore: false };
  if (current.items.length <= incoming.items.length) return incoming;
  return {
    ...incoming,
    items: [...incoming.items, ...current.items.slice(incoming.items.length)],
    hasMore: incoming.scanning && current.hasMore,
    updatesPending: !incoming.scanning,
  };
}

function pageFits(result: LibraryResponse, total: number, known: Set<string>) {
  return (
    result.total === total &&
    result.items.length > 0 &&
    result.items.every(item => {
      if (known.has(item.id)) return false;
      known.add(item.id);
      return true;
    })
  );
}

async function readWindow(
  filters: Parameters<typeof libraryApi.browse>[0],
  request: AbortSignal,
  saved: BrowseWindow | undefined,
): Promise<LibraryResponse> {
  const first = await libraryApi.browse(filters, request);
  if (!saved || first.scopeRevision !== saved.revision || saved.count <= first.items.length) return first;
  const items = first.items.slice();
  const known = new Set(items.map(item => item.id));
  let latest = first;
  while (!request.aborted && latest.hasMore && latest.items.length > 0 && items.length < saved.count) {
    latest = await libraryApi.browse({ ...filters, offset: items.length }, request);
    if (
      latest.scopeRevision !== first.scopeRevision ||
      latest.catalogRevision !== first.catalogRevision ||
      !pageFits(latest, first.total, known)
    )
      return libraryApi.browse(filters, request);
    items.push(...latest.items);
  }
  return { ...latest, items };
}

const emptyLibrary: LibraryResponse = {
  items: [],
  total: 0,
  mediaTypeCounts: { movies: 0, episodes: 0 },
  hasMore: false,
  primaryLanguage: "en",
  contentTypes: [],
  primaryLanguages: [],
  companionLanguages: [],
  scanning: false,
  lastScanAt: null,
};

type Query = {
  primaryLanguage: string;
  companion: string;
  trackType: string;
  mediaType: string;
  query: string;
  search: string;
  searchDraft: RefObject<string>;
};
type Failure = { key: string; message: string; kind: "search" | "more" | "scan" };
export type CatalogPage = { first: string | undefined; added: number; hasMore: boolean };

export function useBrowseCatalog(
  { primaryLanguage, companion, trackType, mediaType, query, search, searchDraft }: Query,
  listenerId: string | undefined,
  onResults: (result: LibraryResponse) => void,
  memory?: BrowseMemory,
) {
  const filters = useMemo(
    () => ({ primaryLanguage, companion, trackType, mediaType, search: query }),
    [primaryLanguage, companion, trackType, mediaType, query],
  );
  const queryKey = JSON.stringify([listenerId, filters]);
  const [library, setLibrary] = useState<Snapshot>(emptyLibrary);
  const [resultsKey, setResultsKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [page, setPage] = useState<CatalogPage>();
  const pageRequest = useRef<AbortController>(null);
  const generation = useRef(0);
  const cancelPage = useCallback(() => {
    generation.current++;
    pageRequest.current?.abort();
    pageRequest.current = null;
    setLoadingMore(false);
    setPage(undefined);
  }, []);

  useEffect(() => {
    const request = new AbortController();
    cancelPage();
    setLoading(true);
    setFailure(null);
    const previous = memory?.read();
    void readWindow(filters, request.signal, previous?.key === queryKey ? previous : undefined)
      .then(result => {
        if (request.signal.aborted) return;
        setLibrary(result);
        setResultsKey(queryKey);
        if (searchDraft.current === filters.search) onResults(result);
      })
      .catch((reason: unknown) => {
        if (request.signal.aborted) return;
        setResultsKey(null);
        if (listenerId) {
          setLibrary(emptyLibrary);
          memory?.remember(undefined);
        }
        setFailure({
          key: queryKey,
          kind: "search",
          message: browseFailure(reason),
        });
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => {
      request.abort();
      pageRequest.current?.abort();
    };
  }, [attempt, filters, listenerId, queryKey, searchDraft, cancelPage, onResults, memory]);

  useScanPolling(!loading && library.scanning && resultsKey === queryKey, Boolean(listenerId), async signal => {
    if (pageRequest.current) return;
    const started = generation.current;
    try {
      const result = await libraryApi.browse(filters, signal);
      if (signal.aborted || started !== generation.current || searchDraft.current !== filters.search) return;
      setLibrary(current => scanSnapshot(current, result));
      onResults(result);
      setFailure(null);
    } catch (reason) {
      if (signal.aborted || started !== generation.current || searchDraft.current !== filters.search) return;
      if (listenerId) {
        memory?.remember(undefined);
        setLibrary(emptyLibrary);
        setResultsKey(null);
      }
      setFailure({
        key: queryKey,
        kind: "scan",
        message: reason instanceof Error ? reason.message : "HearAlong could not update the library scan.",
      });
    }
  });

  async function loadMore() {
    if (loading || pageRequest.current || !library.hasMore) return;
    const request = new AbortController();
    generation.current++;
    pageRequest.current = request;
    setLoadingMore(true);
    setPage(undefined);
    try {
      const result = await libraryApi.browse({ ...filters, offset: library.items.length }, request.signal);
      if (request.signal.aborted) return;
      if (result.scopeRevision !== library.scopeRevision) {
        // A changed permission scope invalidates earlier pages; do not merge them.
        memory?.remember(undefined);
        setLibrary(emptyLibrary);
        setResultsKey(null);
        const firstPage = await libraryApi.browse(filters, request.signal);
        if (!request.signal.aborted) {
          setLibrary(firstPage);
          setResultsKey(queryKey);
          onResults(firstPage);
        }
      } else if (
        result.catalogRevision !== library.catalogRevision ||
        !pageFits(result, library.total, new Set(library.items.map(item => item.id)))
      ) {
        setLibrary({ ...library, updatesPending: true, hasMore: false });
      } else {
        setLibrary({ ...result, items: [...library.items, ...result.items] });
        setPage({ first: result.items[0]?.id, added: result.items.length, hasMore: result.hasMore });
      }
      if (!request.signal.aborted) setFailure(null);
    } catch (reason) {
      if (!request.signal.aborted) {
        if (listenerId) {
          memory?.remember(undefined);
          setLibrary(emptyLibrary);
          setResultsKey(null);
        }
        setFailure({
          key: queryKey,
          kind: "more",
          message: reason instanceof Error ? reason.message : "More library titles could not be loaded.",
        });
      }
    } finally {
      if (pageRequest.current === request && !request.signal.aborted) {
        pageRequest.current = null;
        setLoadingMore(false);
      }
    }
  }

  const sameQuery = search.trim() === query;
  const hasCurrentResults = resultsKey === queryKey && sameQuery;
  const currentFailure = failure?.key === queryKey && sameQuery ? failure : null;
  return {
    library: hasCurrentResults ? library : { ...library, items: [], total: 0, hasMore: false },
    loading: loading || (!hasCurrentResults && !currentFailure),
    loadingMore,
    page,
    queryKey,
    hasCurrentResults,
    error: currentFailure?.message ?? null,
    failedPage: currentFailure?.kind === "more",
    loadMore,
    cancelPage,
    reloadResults() {
      cancelPage();
      setAttempt(value => value + 1);
    },
  };
}
