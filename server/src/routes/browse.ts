import { type EngineSource, normalizeTitle, rankByQuery, type Scope, searchAll, type SeriesGroup } from "../search.js";
import { rankByAnilist, type RatingMeta, ratingsFor } from "../ratings.js";
import { browseByGenres, listGenres, SORT_KEYS, type SortKey } from "../browse.js";
import { withKnownBy } from "../knownby.js";
import { discover, type DiscoverSort } from "../discover.js";
import { type AppContext, pageOf } from "./context.js";

export function browseRoutes(ctx: AppContext) {
  const { app, config, store, fetchImpl, gate, scopeFor, report, answers } = ctx;

  // "Top rated" and "Most popular" use AniList's numbers, the same yardstick for every site
  // (each site's own order is the fallback for series AniList doesn't know).
  async function ranked<T extends { groups: SeriesGroup[] }>(result: T, sort: string): Promise<T> {
    if (sort !== "rating" && sort !== "popular") return result;
    return { ...result, groups: await rankByAnilist(store, result.groups, sort, fetchImpl) };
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

  app.get<{ Querystring: { q?: string; page?: string; sort?: string; source?: string | string[] } }>("/api/search", async (req, reply) => {
    const q = (req.query.q ?? "").trim();
    if (q.length < 2) return reply.code(400).send({ error: "Type at least 2 characters." });
    const sort = sortOf(req.query.sort);
    // Only these sources (by id), when you picked some.
    const picked = new Set(([] as string[]).concat(req.query.source ?? []).filter(Boolean));
    const only = picked.size > 0 ? (s: EngineSource) => picked.has(s.id) : undefined;
    const scope = scopeFor(req);
    const page = pageOf(req.query.page);
    try {
      const res = await answers.get(["search", scope, q, sort, page, [...picked].sort()], async () => {
        if (sort !== "relevance") return ranked(await browseByGenres(config, [], { query: q, sort, fetchImpl, onResult: report, scope, page, only }), sort);
        // With 18+ mode locked, titles you marked not 18+ on 18+ sources still turn up.
        const safe = scope === "safe" ? store.safeMarkedKeys() : new Set<string>();
        const [found, extra] = await Promise.all([
          searchAll(config, q, { fetchImpl, onResult: report, scope, page, only }),
          safe.size > 0 ? searchAll(config, q, { fetchImpl, scope: "adult", page, only }).catch(() => null) : Promise.resolve(null),
        ]);
        if (!extra) return found;
        const groups = [...found.groups];
        for (const g of extra.groups.filter((x) => safe.has(x.key))) {
          const have = groups.find((x) => x.key === g.key);
          if (have) have.hits.push(...g.hits);
          else groups.push(g);
        }
        return { ...found, groups: rankByQuery(groups, q) };
      });
      // Not remembered with the answer: opening a series is what makes its author known.
      const full = page > 1 ? res : await withKnownBy(config, res, q, { fetchImpl, scope, only, allow: (key) => store.safeMarkedKeys().has(key), rank: sort === "relevance" });
      // Titles you marked 18+ on an ordinary source stay out of results while locked, like everywhere else.
      return ctx.adult.withoutMarked(full, scope !== "safe");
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

  app.get<{ Querystring: { genres?: string; q?: string; page?: string; scope?: string; seed?: string; sort?: string; source?: string | string[] } }>("/api/browse", async (req, reply) => {
    const picked = new Set(([] as string[]).concat(req.query.source ?? []).filter(Boolean));
    const only = picked.size > 0 ? (s: EngineSource) => picked.has(s.id) : undefined;
    const genres = (req.query.genres ?? "").split(",").map((g) => g.trim()).filter(Boolean).slice(0, 10);
    const q = (req.query.q ?? "").trim();
    if (genres.length === 0) return reply.code(400).send({ error: "Pick at least one genre." });
    try {
      const sort = sortOf(req.query.sort);
      const scope = requestedScope(req);
      const page = pageOf(req.query.page);
      const seed = /^\d+$/.test(req.query.seed ?? "") ? Number(req.query.seed) : undefined;
      const res = await answers.get(["browse", scope, genres, q, sort, page, seed ?? null, [...picked].sort()], async () =>
        ranked(await browseByGenres(config, genres, { query: q, fetchImpl, onResult: report, scope, sort, page, only, seed }), sort),
      );
      return ctx.adult.withoutMarked(res, scope === "adult");
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });

  app.get<{ Querystring: { sort?: string; adult?: string; page?: string; source?: string | string[] } }>("/api/discover", async (req, reply) => {
    const sort: DiscoverSort = req.query.sort === "latest" ? "latest" : "popular";
    const adult = req.query.adult === "1";
    if (adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    const other = sortOf(req.query.sort);
    // Only these sources (by id), when you picked some.
    const picked = new Set(([] as string[]).concat(req.query.source ?? []).filter(Boolean));
    const within = (only?: (s: EngineSource) => boolean) => (picked.size === 0 ? only : (s: EngineSource) => picked.has(s.id) && (!only || only(s)));
    try {
      // Popular and Latest use each site's own lists; other orders go through each site's sort filter.
      const page = pageOf(req.query.page);
      const own = other === "rating" || other === "newest" || other === "az" ? other : null;
      const res = await answers.get(["discover", adult, own ?? sort, page, [...picked].sort()], async () => {
        const run = (scope: Scope, only?: (s: EngineSource) => boolean) =>
          own
            ? browseByGenres(config, [], { sort: own, fetchImpl, onResult: report, scope, page, only: within(only) })
            : discover(config, sort, { fetchImpl, onResult: report, scope, page, only: within(only) });
        return ranked(adult ? await ctx.adult.adultWithMixed(run) : await run("safe"), own ?? sort);
      });
      return ctx.adult.withoutMarked(res, adult);
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });
}
