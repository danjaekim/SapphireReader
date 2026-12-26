import type { Config } from "./config.js";
import { engineQuery } from "./engine.js";
import type { EngineSource, SourceHit } from "./search.js";

/**
 * Asking many sources for a list without the slowest one holding up the rest: `gather` hands over what has
 * arrived after a moment, and `Trail` stops later pages from asking sources that failed or have no more.
 */

const LIST_MUTATION = `
  mutation ($input: FetchSourceMangaInput!) {
    fetchSourceManga(input: $input) {
      hasNextPage
      mangas { id title thumbnailUrl }
    }
  }`;

export interface SourcePage {
  hits: SourceHit[];
  /** Whether the source says it has a next page. */
  more: boolean;
}

/** One page of a source's own list or search. */
export async function sourcePage(config: Config, source: EngineSource, input: Record<string, unknown>, opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<SourcePage> {
  const data = await engineQuery<{ fetchSourceManga: { hasNextPage?: boolean; mangas: { id: number; title: string; thumbnailUrl: string | null }[] } }>(
    config,
    LIST_MUTATION,
    { input: { source: source.id, ...input } },
    opts,
  );
  const { mangas, hasNextPage } = data.fetchSourceManga;
  return {
    hits: mangas.map((m) => ({ mangaId: m.id, sourceId: source.id, sourceName: source.name, title: m.title, thumbnailUrl: m.thumbnailUrl })),
    more: hasNextPage !== false && mangas.length > 0,
  };
}

/** Enough to fill a screen: with this many, the slower sources are left to catch up. */
const ENOUGH = 12;
const SOON_MS = 1200;
/** By now, anything at all is worth showing. */
const LATE_MS = 3000;

/**
 * Asks every source at once. When some are still out after a moment, `early` gets the lists so far (once; an
 * empty list for a source still out) with how many are missing. Resolves with every list.
 */
export async function gather(sources: EngineSource[], ask: (s: EngineSource) => Promise<SourceHit[]>, early?: (lists: SourceHit[][], waiting: number) => void): Promise<SourceHit[][]> {
  const lists: SourceHit[][] = sources.map(() => []);
  const started = Date.now();
  let left = sources.length;
  let told = !early;
  const look = () => {
    if (told || left === 0) return;
    const spent = Date.now() - started;
    const have = lists.reduce((n, l) => n + l.length, 0);
    if (have > 0 && ((spent >= SOON_MS && have >= ENOUGH) || spent >= LATE_MS)) {
      told = true;
      early!([...lists], left);
    }
  };
  // A little over, since timers may fire a hair before the clock says so.
  const timers = early ? [SOON_MS, LATE_MS].map((ms) => setTimeout(look, ms + 5)) : [];
  try {
    await Promise.all(
      sources.map(async (s, i) => {
        lists[i] = await ask(s);
        left--;
        look();
      }),
    );
  } finally {
    timers.forEach(clearTimeout);
  }
  return lists;
}

/** What each source said on the earlier pages of one list, so the next page only asks the ones worth asking. */
export class Trail {
  private readonly pages = new Map<string, Promise<boolean>>();
  /** Some source had something on some page. */
  found = false;

  /** Asks for a page, unless the source failed on the page before or said that was its last. Waits for that page if it's still out. */
  async turn(sourceId: string, page: number, ask: () => Promise<SourcePage>): Promise<SourceHit[]> {
    const before = this.pages.get(`${sourceId}|${page - 1}`);
    const job = (async (): Promise<SourcePage> => (before && !(await before) ? { hits: [], more: false } : ask()))();
    this.pages.set(
      `${sourceId}|${page}`,
      job.then((r) => r.more, () => false),
    );
    const { hits } = await job;
    if (hits.length > 0) this.found = true;
    return hits;
  }

  /** Whether any of these sources has a page after this one (once they've answered this page). */
  async more(sources: EngineSource[], page: number): Promise<boolean> {
    return (await Promise.all(sources.map((s) => this.pages.get(`${s.id}|${page}`) ?? false))).some(Boolean);
  }
}
