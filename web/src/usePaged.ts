import { warmCovers } from "./coverload";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SearchResult, SeriesGroup } from "./api";
import { parseHash } from "./route";

/** Adds a later page's series to the ones already shown, merging sources for the same series. */
export function mergeResults(a: SearchResult, b: SearchResult): { merged: SearchResult; added: number } {
  const byKey = new Map<string, SeriesGroup>(a.groups.map((g) => [g.key, { ...g, hits: [...g.hits] }]));
  let added = 0;
  for (const g of b.groups) {
    const have = byKey.get(g.key);
    if (!have) {
      byKey.set(g.key, { ...g, hits: [...g.hits] });
      added++;
    } else {
      for (const h of g.hits) if (!have.hits.some((x) => x.mangaId === h.mangaId)) have.hits.push(h);
    }
  }
  const failed = [...a.failed];
  for (const f of b.failed) if (!failed.some((x) => x.sourceName === f.sourceName)) failed.push(f);
  return {
    merged: { ...a, partial: b.partial, waiting: b.waiting, groups: [...byKey.values()], failed, searched: Math.max(a.searched, b.searched) },
    added,
  };
}

/**
 * Adds what the slow sources had to a list already on screen. Nothing down to `keepThrough` (the last card in
 * view) moves: new series go in right after it at the earliest, each next to its neighbour in the full answer.
 */
export function mergeLate(shown: SearchResult, full: SearchResult, keepThrough: string | null): SearchResult {
  const theirs = new Map(full.groups.map((g) => [g.key, g]));
  const groups = shown.groups.map((g) => {
    const f = theirs.get(g.key);
    if (!f) return g;
    return { ...g, ...f, hits: [...g.hits, ...f.hits.filter((h) => !g.hits.some((x) => x.mangaId === h.mangaId))] };
  });
  let keep = groups.findIndex((g) => g.key === keepThrough) + 1;
  const have = new Set(groups.map((g) => g.key));
  let before: string | null = null;
  for (const g of full.groups) {
    if (!have.has(g.key)) {
      const at = before === null ? 0 : groups.findIndex((x) => x.key === before) + 1;
      groups.splice(Math.max(keep, at), 0, g);
      if (at <= keep) keep++;
      have.add(g.key);
    }
    before = g.key;
  }
  const failed = [...shown.failed, ...full.failed.filter((f) => !shown.failed.some((x) => x.sourceName === f.sourceName))];
  return { ...shown, groups, failed, note: full.note ?? shown.note, searched: Math.max(shown.searched, full.searched), partial: false, waiting: 0 };
}

/** The last card you can see, or have scrolled past. */
function lastInView(): string | null {
  let last: string | null = null;
  for (const el of document.querySelectorAll<HTMLElement>(".gridCard[data-key]")) {
    if (el.getBoundingClientRect().top >= window.innerHeight) break;
    last = el.dataset.key!;
  }
  return last;
}

interface CacheEntry {
  result: SearchResult;
  page: number;
  more: boolean;
  scrollY: number;
}

// Results stay in memory so Back returns to the same list, scrolled to the same spot, without asking the sources again.
const cache = new Map<string, CacheEntry>();
const MAX_CACHED = 24;

export function clearPagedCache(): void {
  cache.clear();
}

function remember(key: string, entry: CacheEntry) {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
}

/**
 * Loads page 1 whenever `key` changes (null means "don't load"), then more pages on demand. A page can come
 * `partial` first, with only the quick sources' series; the rest is asked for at once and slotted in below what
 * you're looking at. Stops when a page brings nothing new, or the server says it was the last.
 */
export function usePaged(fetchPage: (page: number, full: boolean) => Promise<SearchResult>, key: string | null) {
  const [result, setResult] = useState<SearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  const page = useRef(1);
  const loading = useRef(false);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;

  const restoreTo = useRef<number | null>(null);
  // The list as it stands, for answers that come in later.
  const shown = useRef<SearchResult | null>(null);
  const show = (key: string, r: SearchResult, page: number, more: boolean) => {
    shown.current = r;
    setResult(r);
    setMore(more);
    remember(key, { result: r, page, more, scrollY: cache.get(key)?.scrollY ?? 0 });
  };
  // The next page, asked for as soon as the current one is shown, so "load more" usually has it ready; the
  // whole of it too when it first came without the slow sources (`best` is the latest it has).
  const ahead = useRef<{ run: number; page: number; promise: Promise<SearchResult>; best?: SearchResult; full?: Promise<SearchResult> } | null>(null);
  const fetchAhead = useCallback((runId: number, nextPage: number) => {
    if (ahead.current?.run === runId && ahead.current.page === nextPage) return;
    const promise = fetchRef.current(nextPage, false);
    const next: NonNullable<typeof ahead.current> = { run: runId, page: nextPage, promise };
    ahead.current = next;
    promise.then(
      (r) => {
        if (runId !== run.current) return;
        next.best = r;
        // Covers for the next page start loading in the background too.
        warmCovers(r.groups);
        if (!r.partial) return;
        next.full = fetchRef.current(nextPage, true);
        next.full.then((f) => {
          next.best = f;
          if (runId === run.current) warmCovers(f.groups);
        }, () => undefined);
      },
      () => undefined,
    );
  }, []);

  /** Waits for the slow sources of a page shown without them. `brought` is how many series that page added so far. */
  const finish = useCallback((id: number, key: string, n: number, brought: number, full: Promise<SearchResult>) => {
    const settle = (r: SearchResult | null) => {
      const now = shown.current;
      if (id !== run.current || !now) return;
      const newest = page.current === n;
      const next = r ? mergeLate(now, r, lastInView()) : { ...now };
      // A later page may be waiting for its own slow sources by now.
      if (!newest) Object.assign(next, { partial: now.partial, waiting: now.waiting });
      else Object.assign(next, { partial: false, waiting: 0 });
      const more = newest && r ? (r.more ?? brought + next.groups.length - now.groups.length > 0) : cache.get(key)?.more ?? false;
      show(key, next, page.current, more);
      if (r) warmCovers(r.groups);
    };
    full.then(settle, () => settle(null));
  }, []);

  useEffect(() => {
    const id = ++run.current;
    page.current = 1;
    loading.current = false;
    setError(null);
    shown.current = null;
    if (key === null) {
      setResult(null);
      setMore(false);
      setBusy(false);
      return;
    }
    ahead.current = null;
    const cached = cache.get(key);
    if (cached) {
      page.current = cached.page;
      restoreTo.current = cached.scrollY;
      show(key, cached.result, cached.page, cached.more);
      setBusy(false);
      // You left before the slow sources had answered.
      if (cached.result.partial) finish(id, key, cached.page, 1, fetchRef.current(cached.page, true));
      if (cached.more) fetchAhead(id, cached.page + 1);
      return;
    }
    restoreTo.current = null;
    // A new tab or filter starts at the top, not wherever the last list was scrolled to.
    window.scrollTo(0, 0);
    setResult(null);
    setMore(false);
    setBusy(true);
    fetchRef.current(1, false).then(
      (r) => {
        if (id !== run.current) return;
        // A result can say for itself whether there's more (MangaBaka tag pages can find nothing on your
        // sources yet have more after them); otherwise an empty page ends the list.
        const hasMore = r.more ?? r.groups.length > 0;
        cache.delete(key); // A new list starts at the top.
        show(key, r, 1, hasMore);
        setBusy(false);
        if (r.partial) finish(id, key, 1, r.groups.length, fetchRef.current(1, true));
        if (hasMore) {
          warmCovers(r.groups);
          fetchAhead(id, 2);
        }
      },
      (e: unknown) => {
        if (id !== run.current) return;
        setError(e instanceof Error ? e.message : "Couldn't load results.");
        setBusy(false);
      },
    );
  }, [key]);

  // Coming back to a remembered list: scroll to where you were once it has drawn.
  useLayoutEffect(() => {
    if (result && restoreTo.current !== null) {
      window.scrollTo(0, restoreTo.current);
      restoreTo.current = null;
    }
  }, [result]);

  // Remember the scroll position when you leave for a series or the reader (the address changes before the
  // page does). Switching tabs, filters or pages isn't "leaving": that list starts from the top next time.
  useEffect(() => {
    if (key === null) return;
    const save = () => {
      const entry = cache.get(key);
      if (!entry) return;
      entry.scrollY = parseHash(location.hash).name === "page" ? 0 : window.scrollY;
    };
    const saveNow = () => {
      const entry = cache.get(key);
      if (entry) entry.scrollY = window.scrollY;
    };
    window.addEventListener("hashchange", save);
    window.addEventListener("pagehide", saveNow);
    return () => {
      window.removeEventListener("hashchange", save);
      window.removeEventListener("pagehide", saveNow);
    };
  }, [key]);

  const loadMore = useCallback(() => {
    if (loading.current || !more || !shown.current || key === null) return;
    loading.current = true;
    const id = run.current;
    const next = page.current + 1;
    // Usually already on its way (or here) from fetchAhead.
    fetchAhead(id, next);
    const got = ahead.current!;
    got.promise
      .then((first) => {
        if (id !== run.current) return;
        const r = got.best ?? first;
        page.current = next;
        const { merged, added } = mergeResults(shown.current!, r);
        // Nothing new yet isn't the end while sources are still out.
        const hasMore = r.more ?? (added > 0 || r.partial === true);
        show(key, merged, next, hasMore);
        if (r.partial) finish(id, key, next, added, got.full ?? fetchRef.current(next, true));
        if (hasMore) fetchAhead(id, next + 1);
      })
      .catch(() => {
        if (id !== run.current) return;
        // Forget the failed page, so a later visit asks for it again.
        if (ahead.current?.page === next) ahead.current = null;
        setMore(false);
      })
      .finally(() => {
        // Only this list's own turn: a new one may be loading by now.
        if (id === run.current) loading.current = false;
      });
  }, [more, key, fetchAhead, finish]);

  return { result, busy, error, more, loadMore };
}
