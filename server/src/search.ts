import type { Config } from "./config.js";
import { engineQuery } from "./engine.js";
import { gather, sourcePage, type Trail } from "./gather.js";

type FetchLike = typeof fetch;

/** Which sources a request may use: ordinary ones, 18+ ones only, or both. */
export type Scope = "safe" | "adult" | "all";

export function inScope(s: EngineSource, scope: Scope): boolean {
  return (s.lang === "en" || s.lang === "all") && (scope === "all" || (scope === "adult" ? s.isNsfw : !s.isNsfw));
}

/**
 * Sources to search for a scope. The same site can be installed twice under one name (say an
 * English and a multi-language build); asking both just shows the same site twice, so keep one,
 * preferring English.
 */
export function scopedSources(all: EngineSource[], scope: Scope, only?: (s: EngineSource) => boolean): EngineSource[] {
  const best = new Map<string, EngineSource>();
  for (const s of all.filter((x) => inScope(x, scope) && (!only || only(x)))) {
    const key = s.name.trim().toLowerCase();
    const have = best.get(key);
    if (!have || (have.lang !== "en" && s.lang === "en")) best.set(key, s);
  }
  return [...best.values()];
}

/** Sources Dan has marked 18+ (or not) by hand, overriding what the extension says. */
let adultOverrides: Record<string, boolean> = {};
export function setAdultOverrides(map: Record<string, boolean>): void {
  adultOverrides = { ...map };
}
export const adultOverrideFor = (id: string): boolean | null => (id in adultOverrides ? adultOverrides[id] : null);

export interface EngineSource {
  id: string;
  name: string;
  lang: string;
  isNsfw: boolean;
  /** What the extension itself says, before any manual override. */
  flaggedNsfw?: boolean;
}

/** Called once per source with how it answered, for health tracking. */
export type SourceReport = (source: EngineSource, r: { ok: boolean; ms: number; error?: string }) => void;

export interface SourceHit {
  mangaId: number;
  sourceId: string;
  sourceName: string;
  title: string;
  thumbnailUrl: string | null;
}

export interface SeriesGroup {
  key: string;
  title: string;
  hits: SourceHit[];
  /** For a merged series: the series whose cover to show (its primary listing). */
  cover?: number;
  /** For a merged series with a preferred version (e.g. Uncensored): the listings in that version, to open first. */
  prefer?: number[];
}

export interface SearchResult {
  groups: SeriesGroup[];
  /** Sources that failed or timed out, so the UI can say results may be incomplete. */
  failed: { sourceName: string; error: string }[];
  searched: number;
  /** This is what the quick sources had; the same request with `full=1` waits for the rest. */
  partial?: boolean;
  /** How many sources are still out. */
  waiting?: number;
  /** false: no source has a next page. */
  more?: boolean;
}

/** What lists shown page by page add to a request. */
export interface Paging<T extends SearchResult = SearchResult> {
  /** Gets what's there when some sources are slow; the full answer follows as the return value. */
  early?: (partial: T) => void;
  /** The list's earlier pages. */
  trail?: Trail;
  /** Each source's list as it comes in. */
  onHits?: (hits: SourceHit[]) => void;
}

/**
 * Titles you merged by hand: a raw key that should count as another one. Set from the store at start
 * and whenever a merge changes, so every comparison of titles (grouping search results, "Also on",
 * carrying reading across sources, your library) treats them as one series.
 */
let titleAliases = new Map<string, string>();
/** How each merged series is shown: its primary listing's name and series id (for the cover). */
let titlePrimaries = new Map<string, { title: string; mangaId: number | null; descMangaId?: number | null; tagsMangaId?: number | null }>();
/** Merged series with a preferred version: canonical key -> the listings (series ids) in that version. */
let preferredListings = new Map<string, number[]>();
export function setTitleAliases(
  map: Map<string, string>,
  primaries: Map<string, { title: string; mangaId: number | null; descMangaId?: number | null; tagsMangaId?: number | null }> = new Map(),
  preferred: Map<string, number[]> = new Map(),
): void {
  titleAliases = map;
  titlePrimaries = primaries;
  preferredListings = preferred;
}

/** The name to show for a title: a merged series' primary name, else the title itself. */
export function displayTitle(title: string): string {
  return titlePrimaries.get(normalizeTitle(title))?.title ?? title;
}

/** The series whose cover a merged series is shown with (its primary listing), or null. */
export function primaryCover(title: string): number | null {
  return titlePrimaries.get(normalizeTitle(title))?.mangaId ?? null;
}

/** The series whose description a merged series is shown with, if one was chosen. */
export function primaryDescription(title: string): number | null {
  return titlePrimaries.get(normalizeTitle(title))?.descMangaId ?? null;
}

/** The series whose tags a merged series has, if one was chosen. */
export function chosenTagsFrom(title: string): number | null {
  return titlePrimaries.get(normalizeTitle(title))?.tagsMangaId ?? null;
}

/** The normalized key a title is matched by, with merges applied. */
export function normalizeTitle(title: string): string {
  const key = rawTitleKey(title);
  return titleAliases.get(key) ?? key;
}

/**
 * The normalized key of the title as written, ignoring merges: lowercased, punctuation and spacing
 * stripped, so "Solo Leveling!" matches "solo leveling".
 */
export function rawTitleKey(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export const groupKey = normalizeTitle;

/** Titles of series seen in recent results, so a cover can be swapped for a merged series' primary one. */
const seenTitles = new Map<number, string>();
export function seenTitle(mangaId: number): string | null {
  return seenTitles.get(mangaId) ?? null;
}

export function groupHits(hits: SourceHit[]): SeriesGroup[] {
  const groups = new Map<string, SeriesGroup>();
  for (const hit of hits) {
    seenTitles.set(hit.mangaId, hit.title);
    if (seenTitles.size > 20000) seenTitles.delete(seenTitles.keys().next().value!);
    const key = normalizeTitle(hit.title);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.hits.push(hit);
    else {
      // A merged series shows as its primary listing (name and cover).
      const primary = titlePrimaries.get(key);
      const prefer = preferredListings.get(key);
      groups.set(
        key,
        primary
          ? { key, title: primary.title, hits: [hit], ...(primary.mangaId !== null ? { cover: primary.mangaId } : {}), ...(prefer?.length ? { prefer } : {}) }
          : { key, title: hit.title, hits: [hit] },
      );
    }
  }
  // Series found on more sources come first; ties keep each source's own ranking.
  return [...groups.values()].sort((a, b) => b.hits.length - a.hits.length);
}

/**
 * Merges each source's list rank by rank (every site's #1, then every #2...), so each site's own
 * order is kept and no single site fills the page. Groups keep that order.
 */
export function interleaveGroups(lists: SourceHit[][]): SeriesGroup[] {
  const interleaved: SourceHit[] = [];
  for (let rank = 0; lists.some((l) => rank < l.length); rank++) {
    for (const l of lists) if (rank < l.length) interleaved.push(l[rank]);
  }
  const groups = groupHits(interleaved);
  const order = new Map<string, number>();
  interleaved.forEach((h, i) => {
    const k = normalizeTitle(h.title);
    if (!order.has(k)) order.set(k, i);
  });
  return groups.sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));
}

/**
 * How well a title matches what was typed: the whole title (100), the title starting with it (80),
 * the words together somewhere in it (60), every word somewhere (40), or some of the words (under 30).
 * Words count only whole ("set" doesn't match "Sets" or "Sima"), ignoring case and punctuation.
 */
export function titleMatch(title: string, query: string): number {
  const q = rawTitleKey(query);
  const t = rawTitleKey(title);
  if (!q || !t) return 0;
  if (t === q) return 100;
  const padded = ` ${t} `;
  if (padded.startsWith(` ${q} `)) return 80;
  if (padded.includes(` ${q} `)) return 60;
  const words = q.split(" ");
  const have = new Set(t.split(" "));
  const found = words.filter((w) => have.has(w)).length;
  if (found === words.length) return 40;
  return Math.round((30 * found) / words.length);
}

/**
 * Orders search results by how well their names match the query, then by how many sources have
 * them, then by the sites' own order. Sites often return loose matches (a word in the description,
 * a similar spelling) ahead of the real one, and one site's whole list would otherwise come first.
 */
export function rankByQuery(groups: SeriesGroup[], query: string): SeriesGroup[] {
  const score = new Map(groups.map((g) => [g.key, Math.max(titleMatch(g.title, query), ...g.hits.map((h) => titleMatch(h.title, query)))]));
  return groups
    .map((g, i) => ({ g, i }))
    .sort((a, b) => score.get(b.g.key)! - score.get(a.g.key)! || b.g.hits.length - a.g.hits.length || a.i - b.i)
    .map((x) => x.g);
}

const SOURCES_QUERY = `{ sources { nodes { id name lang isNsfw } } }`;

// The source list barely changes, and every series page asked for it twice; keep it a minute per engine client.
const sourcesCache = new WeakMap<object, { at: number; value: Promise<{ sources: { nodes: EngineSource[] } }> }>();
export async function listSources(config: Config, fetchImpl?: FetchLike): Promise<EngineSource[]> {
  const owner = (fetchImpl ?? globalThis.fetch) as object;
  const hit = sourcesCache.get(owner);
  let pending = hit && Date.now() - hit.at < 60 * 1000 ? hit.value : null;
  if (!pending) {
    pending = engineQuery<{ sources: { nodes: EngineSource[] } }>(config, SOURCES_QUERY, {}, { fetchImpl });
    sourcesCache.set(owner, { at: Date.now(), value: pending });
    pending.catch(() => sourcesCache.delete(owner));
  }
  const data = await pending;
  return data.sources.nodes.map((n) => ({ ...n, flaggedNsfw: n.isNsfw, isNsfw: id_in(adultOverrides, n.id) ? adultOverrides[n.id] : n.isNsfw }));
}
const id_in = (o: Record<string, boolean>, id: string) => Object.prototype.hasOwnProperty.call(o, id);

export async function searchAll(
  config: Config,
  query: string,
  opts: { fetchImpl?: FetchLike; scope?: Scope; timeoutMs?: number; onResult?: SourceReport; page?: number; only?: (s: EngineSource) => boolean } & Paging = {},
): Promise<SearchResult> {
  const { fetchImpl, scope = "safe", timeoutMs = 8000, onResult, page = 1, only, early, trail, onHits } = opts;
  const all = await listSources(config, fetchImpl);
  // English and multi-language sources only; 18+ sources are used only when 18+ mode is unlocked.
  const sources = scopedSources(all, scope, only);

  const failed: SearchResult["failed"] = [];
  const answer = (lists: SourceHit[][]): SearchResult => ({ groups: rankByQuery(interleaveGroups(lists), query), failed: [...failed], searched: sources.length });
  const results = await gather(
    sources,
    async (source) => {
      const ask = async () => {
        const started = Date.now();
        try {
          const got = await sourcePage(config, source, { type: "SEARCH", page, query }, { fetchImpl, timeoutMs });
          onResult?.(source, { ok: true, ms: Date.now() - started });
          onHits?.(got.hits);
          return got;
        } catch (err) {
          onResult?.(source, { ok: false, ms: Date.now() - started, error: err instanceof Error ? err.message : "unknown error" });
          throw err;
        }
      };
      try {
        return trail ? await trail.turn(source.id, page, ask) : (await ask()).hits;
      } catch (err) {
        failed.push({ sourceName: source.name, error: err instanceof Error ? err.message : "unknown error" });
        return [];
      }
    },
    early && ((lists, waiting) => early({ ...answer(lists), partial: true, waiting })),
  );
  return { ...answer(results), ...(trail && !(await trail.more(sources, page)) ? { more: false } : {}) };
}

const CHAPTERS_MUTATION = `
  mutation ($input: FetchChaptersInput!) {
    fetchChapters(input: $input) {
      chapters { id name chapterNumber uploadDate scanlator }
    }
  }`;

export interface ChapterInfo {
  id: number;
  name: string;
  /** -1 when the extension couldn't work out a number. */
  chapterNumber: number;
  uploadDate: string | null;
  scanlator: string | null;
}

/** Fetches the chapter list from the source site and returns it in reading order, oldest first. */
export async function fetchChapterList(
  config: Config,
  mangaId: number,
  fetchImpl?: FetchLike,
): Promise<ChapterInfo[]> {
  const data = await engineQuery<{
    fetchChapters: {
      chapters: {
        id: number;
        name: string;
        chapterNumber: number;
        uploadDate: string | number;
        scanlator: string | null;
      }[];
    };
  }>(config, CHAPTERS_MUTATION, { input: { mangaId } }, { fetchImpl, timeoutMs: 30000 });

  const chapters = data.fetchChapters.chapters.map<ChapterInfo>((c) => {
    const uploaded = Number(c.uploadDate);
    return {
      id: c.id,
      name: c.name,
      chapterNumber: c.chapterNumber,
      uploadDate: uploaded > 0 ? new Date(uploaded).toISOString() : null,
      scanlator: c.scanlator,
    };
  });
  return sortReadingOrder(chapters);
}

/**
 * Oldest first. Uses chapter numbers when every chapter has one, otherwise upload dates,
 * since extensions return -1 for chapters they couldn't number.
 */
export function sortReadingOrder(chapters: ChapterInfo[]): ChapterInfo[] {
  const allNumbered = chapters.every((c) => c.chapterNumber >= 0);
  const byDate = (a: ChapterInfo, b: ChapterInfo) =>
    (a.uploadDate ?? "").localeCompare(b.uploadDate ?? "") || a.id - b.id;
  return [...chapters].sort(
    allNumbered ? (a, b) => a.chapterNumber - b.chapterNumber || byDate(a, b) : byDate,
  );
}

export interface LatestChapter {
  chapterCount: number;
  latestNumber: number | null;
  latestUploadDate: string | null;
}

export function latestFromChapters(chapters: ChapterInfo[]): LatestChapter {
  const numbered = chapters.filter((c) => c.chapterNumber >= 0);
  if (numbered.length === 0) {
    return { chapterCount: chapters.length, latestNumber: null, latestUploadDate: null };
  }
  const latest = numbered.reduce((a, b) => (b.chapterNumber > a.chapterNumber ? b : a));
  return {
    chapterCount: chapters.length,
    latestNumber: latest.chapterNumber,
    latestUploadDate: latest.uploadDate,
  };
}

const MANGA_QUERY = `
  query ($id: Int!) {
    manga(id: $id) {
      id sourceId title thumbnailUrl author artist description genre status realUrl
    }
  }`;

// Search results only carry a title and cover. The engine fills in author, genres and
// description when asked to refresh the manga from its source.
const FETCH_MANGA_MUTATION = `
  mutation ($input: FetchMangaInput!) {
    fetchManga(input: $input) { manga { id } }
  }`;

export interface MangaDetails {
  id: number;
  sourceId: string;
  sourceName: string | null;
  title: string;
  author: string | null;
  artist: string | null;
  description: string | null;
  genre: string[];
  status: string;
  /** The series' page on the source site, once the engine has read its details. */
  url: string | null;
}

/** Only ordinary web addresses are passed on as links. */
const webUrl = (u: unknown): string | null => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : null);

let detailsHook: ((mangaId: number, tags: string[]) => void) | null = null;
/** Lets the app remember every series' tags it sees, to learn which tags are common and which are telling. */
export function onSeriesTags(hook: ((mangaId: number, tags: string[]) => void) | null): void {
  detailsHook = hook;
}

export async function fetchMangaDetails(
  config: Config,
  mangaId: number,
  fetchImpl?: FetchLike,
): Promise<MangaDetails> {
  // Best effort: if the refresh fails, fall back to whatever the engine already has.
  await engineQuery(config, FETCH_MANGA_MUTATION, { input: { id: mangaId } }, { fetchImpl }).catch(() => {});
  const [data, sources] = await Promise.all([
    engineQuery<{
      manga: Omit<MangaDetails, "sourceName" | "sourceId" | "url"> & { sourceId: string | number; realUrl?: string | null };
    }>(config, MANGA_QUERY, { id: mangaId }, { fetchImpl }),
    listSources(config, fetchImpl).catch(() => [] as EngineSource[]),
  ]);
  const { manga } = data;
  const sourceId = String(manga.sourceId);
  if (manga.genre?.length) detailsHook?.(manga.id, manga.genre);
  return {
    id: manga.id,
    sourceId,
    sourceName: sources.find((s) => s.id === sourceId)?.name ?? null,
    title: manga.title,
    author: manga.author,
    artist: manga.artist,
    description: manga.description,
    genre: manga.genre ?? [],
    status: manga.status,
    url: webUrl(manga.realUrl),
  };
}

const STORED_MANGA_QUERY = `
  query ($id: Int!) {
    manga(id: $id) {
      id sourceId title thumbnailUrl author artist description genre status realUrl initialized
    }
  }`;
const STORED_CHAPTERS_QUERY = `
  query ($id: Int!) {
    chapters(condition: { mangaId: $id }) {
      nodes { id name chapterNumber uploadDate scanlator }
    }
  }`;

/**
 * What the engine already has saved for a series, without asking the source site (fast). `initialized`
 * is false for a series only ever seen in search results (title and cover, nothing else yet).
 */
export async function fetchStoredManga(config: Config, mangaId: number, fetchImpl?: FetchLike): Promise<{ details: MangaDetails; initialized: boolean }> {
  const [data, sources] = await Promise.all([
    engineQuery<{ manga: Omit<MangaDetails, "sourceName" | "sourceId" | "url"> & { sourceId: string | number; realUrl?: string | null; initialized?: boolean } }>(config, STORED_MANGA_QUERY, { id: mangaId }, { fetchImpl }),
    listSources(config, fetchImpl).catch(() => [] as EngineSource[]),
  ]);
  const { manga } = data;
  const sourceId = String(manga.sourceId);
  return {
    initialized: manga.initialized === true,
    details: {
      id: manga.id,
      sourceId,
      sourceName: sources.find((s) => s.id === sourceId)?.name ?? null,
      title: manga.title,
      author: manga.author,
      artist: manga.artist,
      description: manga.description,
      genre: manga.genre ?? [],
      status: manga.status,
      url: webUrl(manga.realUrl),
    },
  };
}

/** The chapter list the engine saved last time it asked the source (fast; may be missing the newest). */
export async function fetchStoredChapters(config: Config, mangaId: number, fetchImpl?: FetchLike): Promise<ChapterInfo[]> {
  const data = await engineQuery<{ chapters: { nodes: { id: number; name: string; chapterNumber: number; uploadDate: string | number; scanlator: string | null }[] } }>(
    config,
    STORED_CHAPTERS_QUERY,
    { id: mangaId },
    { fetchImpl },
  );
  const nodes = Array.isArray(data?.chapters?.nodes) ? data.chapters.nodes : [];
  return sortReadingOrder(
    nodes.map<ChapterInfo>((c) => {
      const uploaded = Number(c.uploadDate);
      return { id: c.id, name: c.name, chapterNumber: c.chapterNumber, uploadDate: uploaded > 0 ? new Date(uploaded).toISOString() : null, scanlator: c.scanlator };
    }),
  );
}

const PAGE_COUNTS_QUERY = `
  query ($ids: [Int!]) {
    chapters(filter: { id: { in: $ids } }) { nodes { id pageCount } }
  }`;

/** How many pages these chapters have, for the ones the engine has opened before (no source site involved). */
export async function fetchPageCounts(config: Config, chapterIds: number[], fetchImpl?: FetchLike): Promise<Map<number, number>> {
  const data = await engineQuery<{ chapters: { nodes: { id: number; pageCount: number }[] } }>(config, PAGE_COUNTS_QUERY, { ids: chapterIds }, { fetchImpl, timeoutMs: 2000 });
  return new Map((data?.chapters?.nodes ?? []).filter((c) => c.pageCount > 0).map((c) => [c.id, c.pageCount]));
}

const PAGES_MUTATION = `
  mutation ($input: FetchChapterPagesInput!) {
    fetchChapterPages(input: $input) { pages }
  }`;

/**
 * Asks the engine for a chapter's page images and returns Sapphire URLs for them.
 * The engine's own page paths are checked against a strict pattern before use.
 */
export async function fetchPageUrls(
  config: Config,
  chapterId: number,
  fetchImpl?: FetchLike,
): Promise<string[]> {
  const data = await engineQuery<{ fetchChapterPages: { pages: string[] } }>(
    config,
    PAGES_MUTATION,
    { input: { chapterId } },
    { fetchImpl, timeoutMs: 45000 },
  );
  return data.fetchChapterPages.pages.map((page) => {
    const path = new URL(page, "http://engine").pathname;
    const m = /^\/api\/v1\/manga\/(\d+)\/chapter\/(\d+)\/page\/(\d+)$/.exec(path);
    if (!m) throw new Error(`unexpected page address from the engine: ${path}`);
    return `/api/read/${m[1]}/${m[2]}/${m[3]}`;
  });
}
