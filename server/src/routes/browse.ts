import { Trail } from "../gather.js";
import { RecentMap } from "../recent.js";
import { type EngineSource, normalizeTitle, type Paging, rankByQuery, type Scope, searchAll, type SearchResult, type SeriesGroup } from "../search.js";
import { rankByAnilist, type RatingMeta, ratingsFor } from "../ratings.js";
import { browseByGenres, type BrowseResult, listGenres, SORT_KEYS, type SortKey } from "../browse.js";
import { withKnownBy } from "../knownby.js";
import { discover, type DiscoverSort } from "../discover.js";
import { type AppContext, pageOf } from "./context.js";

export function browseRoutes(ctx: AppContext) {
  const { app, config, store, fetchImpl, gate, scopeFor, report, answers } = ctx;

  // "Top rated" and "Most popular" use AniList's numbers, the same yardstick for every site
  // (each site's own order is the fallback for series AniList doesn't know).
  async function ranked<T extends { groups: SeriesGroup[] }>(result: T, sort: string, waitMs?: number): Promise<T> {
    if (sort !== "rating" && sort !== "popular") return result;
    return { ...result, groups: await rankByAnilist(store, result.groups, sort, fetchImpl, waitMs) };
  }
  /** Scores AniList hasn't given yet shouldn't hold up the first results for long. */
  const SCORES_MS = 1200;

  // What the sources said on a list's earlier pages, so later pages skip ones that failed or ran out.
  const trails = new RecentMap<string, Trail>(60);
  function trailOf(list: unknown[], page: number): Trail {
    const k = JSON.stringify(list);
    const have = trails.get(k);
    // Page 1 starts over: a source that failed last time gets another go.
    if (have && page > 1) return have;
    const fresh = new Trail();
    trails.set(k, fresh);
    return fresh;
  }
  /**
   * One page of a list, from memory or the sources. Unless `full` is asked for, slow sources don't hold it up:
   * it comes marked `partial`, and the same address with `full=1` gives the rest.
   */
  function page<T extends SearchResult>(list: unknown[], n: number, sort: string, full: boolean, run: (paging: Paging<T>) => Promise<T>): Promise<T> {
    return answers.get<T>(
      [...list, n],
      async (tell) => {
        const early = (r: T) => tell(ranked(r, sort, SCORES_MS));
        const all = await run({ early, trail: trailOf(list, n), onHits: (hits) => ctx.covers.warm(hits, n) });
        if (sort === "rating" || sort === "popular") early({ ...all, partial: true, waiting: 0 });
        return ranked(all, sort);
      },
      full,
    );
  }

  // AniList scores for a few titles at a time, so cards can show them without slowing the lists down.
  app.post<{ Body: { titles?: unknown; alts?: unknown } }>("/api/ratings", async (req, reply) => {
    const titles = Array.isArray(req.body?.titles) ? (req.body!.titles as unknown[]).filter((t): t is string => typeof t === "string" && t.length > 0).slice(0, 60) : [];
    if (titles.length === 0) return reply.code(400).send({ error: "No titles." });
    // Other names for a title (from its description), tried when the main title finds nothing.
    const alts: Record<string, string[]> = {};
    if (req.body?.alts && typeof req.body.alts === "object") {
      for (const [t, list] of Object.entries(req.body.alts as Record<string, unknown>)) {
        if (Array.isArray(list)) alts[t] = list.filter((a): a is string => typeof a === "string").slice(0, 15);
      }
    }
    const meta = await ratingsFor(store, titles, fetchImpl, alts).catch(() => new Map<string, RatingMeta>());
    const out: Record<string, { score: number | null; popularity: number | null; banner: string | null; mu: number | null }> = {};
    for (const t of titles) {
      const m = meta.get(normalizeTitle(t));
      // Only AniList's own image host, so a page never loads art from somewhere unexpected.
      const banner = m?.banner && /^https:\/\/s\d*\.anilist\.co\//.test(m.banner) ? m.banner : null;
      out[t] = { score: m?.score ?? null, popularity: m?.popularity ?? null, banner, mu: m?.mu ?? null };
    }
    return { ratings: out };
  });

  const sortOf = (v: string | undefined): SortKey => (SORT_KEYS.includes(v as SortKey) ? (v as SortKey) : "relevance");

  app.get<{ Querystring: { q?: string; page?: string; sort?: string; source?: string | string[]; full?: string } }>("/api/search", async (req, reply) => {
    const q = (req.query.q ?? "").trim();
    if (q.length < 2) return reply.code(400).send({ error: "Type at least 2 characters." });
    const sort = sortOf(req.query.sort);
    // Only these sources (by id), when you picked some.
    const picked = new Set(([] as string[]).concat(req.query.source ?? []).filter(Boolean));
    const only = picked.size > 0 ? (s: EngineSource) => picked.has(s.id) : undefined;
    const scope = scopeFor(req);
    const n = pageOf(req.query.page);
    try {
      const res = await page<SearchResult>(["search", scope, q, sort, [...picked].sort()], n, sort, req.query.full === "1", async (paging) => {
        if (sort !== "relevance") return browseByGenres(config, [], { query: q, sort, fetchImpl, onResult: report, scope, page: n, only, ...paging });
        // With 18+ mode locked, titles you marked not 18+ on 18+ sources still turn up.
        const safe = scope === "safe" ? store.safeMarkedKeys() : new Set<string>();
        const [found, extra] = await Promise.all([
          searchAll(config, q, { fetchImpl, onResult: report, scope, page: n, only, ...paging }),
          safe.size > 0 ? searchAll(config, q, { fetchImpl, scope: "adult", page: n, only }).catch(() => null) : Promise.resolve(null),
        ]);
        if (!extra) return found;
        const groups = [...found.groups];
        for (const g of extra.groups.filter((x) => safe.has(x.key))) {
          const have = groups.find((x) => x.key === g.key);
          if (have) have.hits.push(...g.hits);
          else groups.push(g);
        }
        return { ...found, more: undefined, groups: rankByQuery(groups, q) };
      });
      // Not remembered with the answer: opening a series is what makes its author known.
      const all = n > 1 ? res : await withKnownBy(config, res, q, { fetchImpl, scope, only, allow: (key) => store.safeMarkedKeys().has(key), rank: sort === "relevance" });
      // Titles you marked 18+ on an ordinary source stay out of results while locked, like everywhere else.
      return ctx.adult.withoutMarked(all, scope !== "safe");
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });

  // Which sources a genre request may use: the page says what it is ("safe" ordinary pages, "adult" the 18+ page);
  // anything beyond ordinary sources needs the 18+ lock open.
  const requestedScope = (req: { headers: { cookie?: string }; query: unknown }): Scope => {
    const asked = (req.query as { scope?: string }).scope;
    if (asked === "adult" || asked === "all") return gate.unlocked(req.headers.cookie) ? asked : "safe";
    if (asked === "safe") return "safe";
    return scopeFor(req);
  };

  app.get("/api/genres", async (req, reply) => {
    try {
      return { genres: await listGenres(config, { fetchImpl, scope: requestedScope(req) }) };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });

  app.get<{ Querystring: { genres?: string; q?: string; page?: string; scope?: string; seed?: string; sort?: string; source?: string | string[]; full?: string } }>("/api/browse", async (req, reply) => {
    const picked = new Set(([] as string[]).concat(req.query.source ?? []).filter(Boolean));
    const only = picked.size > 0 ? (s: EngineSource) => picked.has(s.id) : undefined;
    const genres = (req.query.genres ?? "").split(",").map((g) => g.trim()).filter(Boolean).slice(0, 10);
    const q = (req.query.q ?? "").trim();
    if (genres.length === 0) return reply.code(400).send({ error: "Pick at least one genre." });
    try {
      const sort = sortOf(req.query.sort);
      const scope = requestedScope(req);
      const n = pageOf(req.query.page);
      const seed = /^\d+$/.test(req.query.seed ?? "") ? Number(req.query.seed) : undefined;
      const res = await page<BrowseResult>(["browse", scope, genres, q, sort, seed ?? null, [...picked].sort()], n, sort, req.query.full === "1", (paging) =>
        browseByGenres(config, genres, { query: q, fetchImpl, onResult: report, scope, sort, page: n, only, seed, ...paging }),
      );
      return ctx.adult.withoutMarked(res, scope === "adult");
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });

  app.get<{ Querystring: { sort?: string; adult?: string; page?: string; source?: string | string[]; full?: string } }>("/api/discover", async (req, reply) => {
    const sort: DiscoverSort = req.query.sort === "latest" ? "latest" : "popular";
    const adult = req.query.adult === "1";
    if (adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    const other = sortOf(req.query.sort);
    // Only these sources (by id), when you picked some.
    const picked = new Set(([] as string[]).concat(req.query.source ?? []).filter(Boolean));
    const within = (only?: (s: EngineSource) => boolean) => (picked.size === 0 ? only : (s: EngineSource) => picked.has(s.id) && (!only || only(s)));
    try {
      // Popular and Latest use each site's own lists; other orders go through each site's sort filter.
      const n = pageOf(req.query.page);
      const own = other === "rating" || other === "newest" || other === "az" ? other : null;
      const res = await page<SearchResult>(["discover", adult, own ?? sort, [...picked].sort()], n, own ?? sort, req.query.full === "1", ({ early, trail, onHits }) => {
        const run = (scope: Scope, only?: (s: EngineSource) => boolean, soon?: (r: SearchResult) => void): Promise<SearchResult> => {
          // On the 18+ page most of what mixed sources list isn't shown, so their covers wait until they're asked for.
          const paging = { fetchImpl, onResult: report, scope, page: n, only: within(only), trail, early: soon, ...(adult && scope === "safe" ? {} : { onHits }) };
          return own ? browseByGenres(config, [], { sort: own, ...paging }) : discover(config, sort, paging);
        };
        return adult ? ctx.adult.adultWithMixed(run, early) : run("safe", undefined, early);
      });
      return ctx.adult.withoutMarked(res, adult);
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });
}
