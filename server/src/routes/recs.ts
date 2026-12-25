import { displayTitle, normalizeTitle, type SeriesGroup } from "../search.js";
import { recommendShelves } from "../discover.js";
import { canonKey } from "../genres.js";
import { browseByGenres } from "../browse.js";
import { ratingsFor } from "../ratings.js";
import { alsoLiked } from "../alsoliked.js";
import { deepRecommendations } from "../deep.js";
import type { AppContext } from "./context.js";

export interface Recs {
  forgetRecs: () => void;
}

export function recsRoutes(ctx: AppContext): Recs {
  const { app, config, store, fetchImpl, gate, report } = ctx;

  /** Merges and primary tags change what recommendations are built from. */
  function forgetRecs() {
    store.recCacheClear();
    recEmpties.clear();
  }

  // ---- "For you" caching ------------------------------------------------------------------------
  // Answers are kept (in the database, so restarts don't lose them) and reused while what they were built
  // from is unchanged. When your library, likes or favorite tags change they're rebuilt, but no sooner than
  // REC_MIN_GAP after the last build; the page then offers a Refresh button. Hidden tags, "Not interested"
  // and what's already in your library are applied each time an answer is served, so they take effect at once.
  const REC_MIN_GAP_MS = 3 * 3600 * 1000;
  const REC_MAX_AGE_MS = 24 * 3600 * 1000;
  type RecGroups = { groups: SeriesGroup[] };
  async function recScrub(value: unknown, adult: boolean): Promise<unknown> {
    const own = new Set(store.libraryTitles(adult).map(normalizeTitle));
    const notKeys = new Set(store.notInterested(adult).map((n) => n.titleKey));
    // Titles you've marked 18+ leave the ordinary page's answers, and ones marked not 18+ leave the 18+ page's.
    const moved = adult ? store.safeMarkedKeys() : store.adultMarkedKeys();
    const ok = (g: SeriesGroup) => !own.has(g.key) && !notKeys.has(g.key) && !moved.has(g.key) && !g.hits.some((h) => store.inLibrary(h.mangaId));
    const v = JSON.parse(JSON.stringify(value)) as { groups?: SeriesGroup[]; shelves?: (RecGroups & { from?: string; examples?: string[] })[]; rows?: (RecGroups & { from?: string; examples?: string[] })[] };
    const clean = async (groups: SeriesGroup[]) => ctx.similar.withoutHidden(groups.filter(ok));
    if (v.groups) v.groups = await clean(v.groups);
    for (const key of ["shelves", "rows"] as const) {
      const list = v[key];
      if (!list) continue;
      for (const r of list) {
        r.groups = await clean(r.groups);
        if (r.from) r.from = displayTitle(r.from);
        if (r.examples) r.examples = r.examples.map(displayTitle);
      }
      v[key] = list.filter((r) => r.groups.length > 0) as never;
    }
    return v;
  }
  const recEmpty = (v: unknown) => {
    const x = v as { groups?: unknown[]; shelves?: unknown[]; rows?: unknown[] };
    return !(x.groups?.length || x.shelves?.length || x.rows?.length);
  };
  // An empty answer is remembered for a few minutes only (and not over a restart), so opening the page again
  // doesn't start the whole search over, while sites that were down get another chance soon.
  const REC_EMPTY_MS = 10 * 60 * 1000;
  const recEmpties = new Map<string, { key: string; at: number; value: object }>();
  async function recommend<T extends object>(kind: string, adult: boolean, key: string, refresh: boolean, compute: () => Promise<T>) {
    const stored = store.recCacheGet(kind, adult);
    // An empty answer (nothing to learn from yet, or the sites didn't answer) is never saved.
    const cached = stored && !recEmpty(stored.value) ? stored : null;
    const now = Date.now();
    let use: { at: number; value: unknown; stale: boolean } | null = null;
    if (cached && !refresh) {
      const age = now - cached.at;
      if (cached.key === key && age < REC_MAX_AGE_MS) use = { at: cached.at, value: cached.value, stale: false };
      else if (cached.key !== key && age < REC_MIN_GAP_MS) use = { at: cached.at, value: cached.value, stale: true };
    }
    const slot = `${kind}.${adult ? 1 : 0}`;
    const nothing = recEmpties.get(slot);
    if (!use && !refresh && nothing?.key === key && now - nothing.at < REC_EMPTY_MS) use = { at: nothing.at, value: nothing.value, stale: false };
    if (!use) {
      try {
        const value = await compute();
        if (recEmpty(value)) recEmpties.set(slot, { key, at: now, value });
        else {
          recEmpties.delete(slot);
          store.recCacheSet(kind, adult, key, now, value);
        }
        use = { at: now, value, stale: false };
      } catch (err) {
        // The sources aren't answering: an older answer beats an error.
        if (!cached) throw err;
        use = { at: cached.at, value: cached.value, stale: cached.key !== key };
      }
    }
    return { ...(await recScrub(use.value, adult) as object), computedAt: use.at, stale: use.stale };
  }

  // "For you" learns from the genres of what's in your library; cached so the page opens fast.
  // The 18+ page has its own taste profile and never mixes with the ordinary one.
  app.get<{ Querystring: { adult?: string; refresh?: string } }>("/api/for-you", async (req, reply) => {
    const adult = req.query.adult === "1";
    if (adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    const liked = ctx.taste.tasteSignals(adult);
    const titles = store.libraryTitles(adult);
    const key = JSON.stringify([liked.map((l) => [l.mangaId, Math.round(l.weight * 10), l.tags ?? null, l.primary ?? null]), titles.length, ctx.mangabaka.bakaKnown(liked), "importance-v2"]);
    try {
      return await recommend("for-you", adult, key, req.query.refresh === "1", async () => {
        const result = await recommendShelves(config, liked, titles, {
          boost: ctx.mangabaka.tasteBoost(liked, store.notInterested(adult)),
          fetchImpl,
          onResult: report,
          scope: adult ? "adult" : "safe",
          hidden: new Set(ctx.taste.hiddenTags().map(canonKey)),
          disliked: store.notInterested(adult),
          // The 18+ page also looks on mixed sources, keeping only the series found to be adult.
          browse: adult
            ? (tags, strict) => ctx.adult.adultWithMixed((scope, only) => browseByGenres(config, tags, { fetchImpl, onResult: report, scope, only, strict, timeoutMs: 9000 }))
            : undefined,
          knowledge: { weight: ctx.taste.flatWeight, tagsOf: (m) => store.seriesTags(m), importanceOf: ctx.taste.candidateImportance },
          scores: async (list) => {
            const meta = await ratingsFor(store, list, fetchImpl, {}, false);
            return new Map([...meta].map(([k, m]) => [k, m.score]));
          },
        });
        ctx.mangabaka.enrichGroups(result.groups, 20);
        return result;
      });
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });

  // "Readers of X also liked" (AniList's and MangaUpdates' reader recommendations, found on your sources). Separate from
  // /api/for-you because finding each one on your sources is slow; the page adds these rows when they arrive.
  app.get<{ Querystring: { adult?: string; refresh?: string } }>("/api/for-you/also-liked", async (req, reply) => {
    const adult = req.query.adult === "1";
    if (adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    const liked = store.likedSeries(adult);
    const key = JSON.stringify([liked.map((l) => [l.mangaId, Math.round(l.weight * 10)]), "mu-v1"]);
    try {
      return await recommend("also-liked", adult, key, req.query.refresh === "1", async () => {
        const own = new Set(store.libraryTitles(adult).map(normalizeTitle));
        const notKeys = new Set(store.notInterested(adult).map((n) => n.titleKey));
        const rows = await alsoLiked(config, store, liked, {
          fetchImpl,
          onResult: report,
          // On the 18+ page an AniList pick may be on any of your sources, mixed ones included.
          scope: adult ? "all" : "safe",
          skip: (g) => own.has(g.key) || notKeys.has(g.key) || g.hits.some((h) => store.inLibrary(h.mangaId)) || (!adult && ctx.mangabaka.explicitOnBaka(g)),
          updates: ctx.mangabaka.updatesRecsFor,
        });
        return { rows };
      });
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Couldn't reach AniList." });
    }
  });

  // The deeper rows: themes shared across everything you like, and a wide pool ranked by full tag lists.
  // Slow (it reads tags for many candidates), so it's its own request and the page adds the rows when they come.
  app.get<{ Querystring: { adult?: string; refresh?: string } }>("/api/for-you/deep", async (req, reply) => {
    const adult = req.query.adult === "1";
    if (adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    const liked = ctx.taste.tasteSignals(adult);
    const titles = store.libraryTitles(adult);
    const key = JSON.stringify([liked.map((l) => [l.mangaId, Math.round(l.weight * 10), l.tags ?? null, l.primary ?? null]), titles.length, ctx.mangabaka.bakaKnown(liked), "importance-v2"]);
    try {
      return await recommend("deep", adult, key, req.query.refresh === "1", async () => {
        const rows = await deepRecommendations(liked, titles, {
          boost: ctx.mangabaka.tasteBoost(liked, store.notInterested(adult)),
          weight: ctx.taste.flatWeight,
          importanceOf: ctx.taste.candidateImportance,
          tagsOf: (m) => store.seriesTags(m),
          fetchTags: async (id) => {
            const tags = (await ctx.series.detailsFor(id)).genre ?? [];
            if (tags.length > 0) store.recordSeriesTags(id, tags);
            return tags;
          },
          browse: (tags, strict) =>
            adult
              ? ctx.adult.adultWithMixed((scope, only) => browseByGenres(config, tags, { fetchImpl, onResult: report, scope, only, strict, timeoutMs: 9000 }))
              : browseByGenres(config, tags, { fetchImpl, onResult: report, scope: "safe", strict, timeoutMs: 9000 }),
          hidden: new Set(ctx.taste.hiddenTags().map(canonKey)),
          disliked: store.notInterested(adult),
        });
        ctx.mangabaka.enrichGroups(rows.flatMap((r) => r.groups), 20);
        return { rows };
      });
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });

  // ♥ a series: it counts toward "For you" whether or not it's in the library.
  app.put<{ Params: { id: string }; Body: { on?: unknown } }>("/api/manga/:id/like", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    const on = req.body?.on !== false;
    if (!on) {
      store.setLiked(id, "", false, false);
    } else {
      // Likes learn from the series' tags and keep 18+ ones with the 18+ taste, so read the details.
      const manga = await ctx.series.detailsFor(id).catch(() => null);
      if (!manga) return reply.code(502).send({ error: "Couldn't read this series from its source." });
      if ((manga.genre ?? []).length > 0) store.recordSeriesTags(id, manga.genre);
      const adult = store.adultMark(manga.title) ?? ((await ctx.sources.adultSourceOf(manga.sourceId)) || store.seriesAdult([id]).get(id) === true);
      store.setLiked(id, manga.title, adult, true);
    }
    return { liked: on };
  });

  // "Not interested" on a recommendation: it's never suggested again, and its tags count a little against.
  app.put<{ Params: { id: string }; Body: { title?: unknown; on?: unknown; adult?: unknown } }>("/api/manga/:id/not-interested", async (req, reply) => {
    const id = Number(req.params.id);
    const title = req.body?.title;
    if (!Number.isInteger(id) || typeof title !== "string" || !title.trim()) return reply.code(400).send({ error: "Needs the series id and title." });
    const on = req.body?.on !== false;
    // Its tags are what count against; read them from the source if they aren't known yet.
    if (on && !store.seriesTags(id)) {
      const tags = await ctx.series.detailsFor(id).then((m) => m.genre ?? [], () => []);
      if (tags.length > 0) store.recordSeriesTags(id, tags);
    }
    store.markNotInterested(id, title, req.body?.adult === true, on);
    return { ok: true };
  });

  return { forgetRecs };
}
