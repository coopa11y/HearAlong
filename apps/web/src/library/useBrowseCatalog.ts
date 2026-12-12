import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { LibraryResponse } from "@hearalong/shared";
import { libraryApi } from "../api/libraryApi.js";

const emptyLibrary: LibraryResponse = {
  items: [], total: 0, mediaTypeCounts: { movies: 0, episodes: 0 }, hasMore: false, primaryLanguage: "en",
  contentTypes: [], primaryLanguages: [], companionLanguages: [], scanning: false, lastScanAt: null,
};

type Query = { primaryLanguage: string; companion: string; trackType: string; mediaType: string; query: string; search: string; searchDraft: RefObject<string> };
type Failure = { key: string; message: string; kind: "search" | "more" | "scan" };
export type CatalogPage = { first: string | undefined; added: number; hasMore: boolean };

export function useBrowseCatalog({ primaryLanguage, companion, trackType, mediaType, query, search, searchDraft }: Query,
  listenerId: string | undefined, onResults: (result: LibraryResponse) => void) {
  const filters = useMemo(() => ({ primaryLanguage, companion, trackType, mediaType, search: query }),
    [primaryLanguage, companion, trackType, mediaType, query]);
  const queryKey = JSON.stringify([listenerId, filters]);
  const [library, setLibrary] = useState(emptyLibrary);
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
    void libraryApi.browse(filters, request.signal).then(result => {
      if (request.signal.aborted) return;
      setLibrary(result);
      setResultsKey(queryKey);
      if (searchDraft.current === filters.search) onResults(result);
    }).catch((reason: unknown) => {
      if (request.signal.aborted) return;
      setResultsKey(null);
      if (listenerId) setLibrary(emptyLibrary);
      setFailure({ key: queryKey, kind: "search", message: reason instanceof Error ? reason.message : "HearAlong could not load the library." });
    }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => { request.abort(); pageRequest.current?.abort(); };
  }, [attempt, filters, listenerId, queryKey, searchDraft, cancelPage, onResults]);

  useEffect(() => {
    if (loading || !library.scanning || resultsKey !== queryKey) return;
    const request = new AbortController();
    let requestPending = false;
    const poll = async () => {
      if (requestPending || pageRequest.current) return;
      const started = generation.current;
      requestPending = true;
      try {
        const result = await libraryApi.browse(filters, request.signal);
        if (request.signal.aborted || started !== generation.current || searchDraft.current !== filters.search) return;
        setLibrary(result);
        onResults(result);
        setFailure(null);
      } catch (reason) {
        if (request.signal.aborted || started !== generation.current || searchDraft.current !== filters.search) return;
        if (listenerId) {
          setLibrary(emptyLibrary);
          setResultsKey(null);
        }
        setFailure({ key: queryKey, kind: "scan", message: reason instanceof Error ? reason.message : "HearAlong could not update the library scan." });
      } finally { requestPending = false; }
    };
    const first = window.setTimeout(() => void poll(), listenerId ? 5_000 : 250);
    const timer = window.setInterval(() => void poll(), listenerId ? 5_000 : 1_500);
    return () => {
      request.abort();
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [filters, library.scanning, listenerId, loading, queryKey, resultsKey, searchDraft, onResults, attempt]);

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
        setLibrary(emptyLibrary);
        setResultsKey(null);
        const firstPage = await libraryApi.browse(filters, request.signal);
        if (!request.signal.aborted) {
          setLibrary(firstPage);
          setResultsKey(queryKey);
          onResults(firstPage);
        }
      } else {
        setLibrary({ ...result, items: [...library.items, ...result.items] });
        setPage({ first: result.items[0]?.id, added: result.items.length, hasMore: result.hasMore });
      }
      if (!request.signal.aborted) setFailure(null);
    } catch (reason) {
      if (!request.signal.aborted) {
        if (listenerId) {
          setLibrary(emptyLibrary);
          setResultsKey(null);
        }
        setFailure({ key: queryKey, kind: "more", message: reason instanceof Error ? reason.message : "More library titles could not be loaded." });
      }
    } finally {
      if (pageRequest.current === request && !request.signal.aborted) { pageRequest.current = null; setLoadingMore(false); }
    }
  }

  const sameQuery = search.trim() === query;
  const hasCurrentResults = resultsKey === queryKey && sameQuery;
  const currentFailure = failure?.key === queryKey && sameQuery ? failure : null;
  return {
    library: hasCurrentResults ? library : { ...library, items: [], total: 0, hasMore: false },
    loading: loading || (!hasCurrentResults && !currentFailure), loadingMore, page,
    hasCurrentResults, error: currentFailure?.message ?? null,
    retryable: Boolean(currentFailure), failedPage: currentFailure?.kind === "more",
    loadMore, cancelPage,
    reloadResults() { cancelPage(); setAttempt(value => value + 1); },
  };
}
