import { FAVORITES_ID, type LikedSeries } from "../discover.js";
import { displayTitle, normalizeTitle, type Scope, type SearchResult, type SeriesGroup } from "../search.js";
import { type BakaSeries, type BakaTag, bakaUrl, findOnBaka, MangaBaka, type TagWeight, type UpdatesRec } from "../mangabaka.js";
import { bakaVector, boostFrom, cosine, type TagVector, tasteVector } from "../bakatags.js";
import { parseDescription } from "../description.js";
import { findOnSources } from "../alsoliked.js";
import { canonKey } from "../genres.js";
import { type AppContext, pageOf } from "./context.js";

export interface SimilarStats { telling: string[]; listed: number; pool: number; ranked: number; tried: number; found: number }

export interface Mangabaka {
  bakaKnown: (liked: LikedSeries[]) => number;
  tasteBoost: (liked: LikedSeries[], disliked: { titleKey: string }[]) => ((g: SeriesGroup) => number) | undefined;
  enrichGroups: (groups: SeriesGroup[], max?: number) => void;
  explicitOnBaka: (g: SeriesGroup) => boolean;
  updatesRecsFor: (title: string) => Promise<UpdatesRec[]>;
  bakaFor: (mangaId: number, refresh: boolean) => Promise<{ status: string; match: ReturnType<(d: BakaSeries, manual: boolean) => { id: number; title: string; url: string; contentRating: string | null; type: string | null; year: string | null; rating: number | null; manual: boolean; tags: { name: string; path: string; weight: TagWeight; genre: boolean; id?: number | undefined; }[]; }> | null; }>;
  groupVec: (g: SeriesGroup) => TagVector | null;
  bakaSimilar: (self: BakaSeries, opts: { scope: Scope; explicit: boolean; primary?: string[] }) => Promise<{ groups: SeriesGroup[]; shared: string[]; stats: SimilarStats }>;
}

export function mangabakaRoutes(ctx: AppContext): Mangabaka {
  const { app, config, options, store, fetchImpl, gate, scopeFor, report } = ctx;

  // ---- MangaBaka: detailed, weighted tags and a content rating for a series -----------------------
  const baka = options.baka ?? new MangaBaka(fetchImpl);
  const BAKA_FRESH_MS = 14 * 24 * 3600 * 1000;
  const BAKA_MISS_MS = 7 * 24 * 3600 * 1000;
  const WEIGHT_ORDER: TagWeight[] = ["core", "defining", "recurrent", "incidental", "unweighted"];
  const bakaView = (d: BakaSeries, manual: boolean) => ({
    id: d.id,
    title: d.title,
    url: bakaUrl(d.id),
    contentRating: d.contentRating,
    type: d.type,
    year: d.year,
    rating: d.rating,
    manual,
    // Spoiler tags never leave the server; the rest come most telling first.
    tags: d.tags
      .filter((t) => !t.spoiler)
      .sort((a, b) => WEIGHT_ORDER.indexOf(a.weight) - WEIGHT_ORDER.indexOf(b.weight))
      .map((t) => ({ ...(t.id !== undefined ? { id: t.id } : {}), name: t.name, path: t.path, weight: t.weight, genre: t.genre })),
  });
  /** The series' MangaBaka entry: remembered for two weeks (a miss for one), looked up again after that. */
  // The series page and Similar ask at the same moment; share one lookup.
  const bakaInFlight = new Map<string, Promise<{ status: string; match: ReturnType<typeof bakaView> | null }>>();
  function bakaFor(mangaId: number, refresh: boolean) {
    const k = `${mangaId}|${refresh}`;
    const running = bakaInFlight.get(k);
    if (running) return running;
    const p = bakaLookup(mangaId, refresh).finally(() => bakaInFlight.delete(k));
    bakaInFlight.set(k, p);
    return p;
  }
  async function bakaLookup(mangaId: number, refresh: boolean): Promise<{ status: string; match: ReturnType<typeof bakaView> | null }> {
    const manga = await ctx.series.detailsFor(mangaId);
    const key = normalizeTitle(manga.title);
    const link = store.bakaLink(key);
    const age = link ? Date.now() - Date.parse(link.fetchedAt) : Infinity;
    const data = link?.data as BakaSeries | null | undefined;
    if (link && !refresh) {
      if (link.mbId === null && (link.manual || age < BAKA_MISS_MS)) return { status: link.manual ? "none-manual" : "none", match: null };
      // Records saved before tag ids were kept can't drive tag searches (Similar's "telling" tags came back
      // empty, Dan's debug output Nov 24), so those are fetched again, at most hourly.
      const noIds = !!data && data.tags.length > 0 && data.tags.every((t) => t.id === undefined) && age > 3600 * 1000;
      if (link.mbId !== null && data && age < BAKA_FRESH_MS && !noIds) return { status: "matched", match: bakaView(data, link.manual) };
    }
    try {
      let id = link?.manual || (link?.mbId != null && !refresh) ? link!.mbId : null;
      if (id === null && !link?.manual) {
        const description = await ctx.merges.shownDescription(manga).catch(() => manga.description);
        const names = [displayTitle(manga.title), manga.title, ...ctx.merges.mergedWith(manga.title).map((m) => m.title), ...parseDescription(description, manga.title).altTitles];
        const anilistId = store.getTrackerLink(mangaId, "anilist")?.mediaId ?? store.anilistMeta([key]).get(key)?.anilistId ?? null;
        id = (await findOnBaka(baka, names, anilistId))?.id ?? null;
      }
      const series = id !== null ? await baka.series(id) : null;
      store.putBakaLink(key, series?.id ?? null, link?.manual ?? false, series);
      return series ? { status: "matched", match: bakaView(series, link?.manual ?? false) } : { status: link?.manual ? "none-manual" : "none", match: null };
    } catch (err) {
      app.log.warn(err, "couldn't reach MangaBaka");
      // Offline or busy: what we knew before is better than nothing.
      return { status: "unavailable", match: data ? bakaView(data, link?.manual ?? false) : null };
    }
  }
  /** The MangaBaka tag vector for a title key, if that series has been matched. */
  const bakaVecFor = (key: string): TagVector | null => {
    const d = store.bakaLink(key)?.data as BakaSeries | null | undefined;
    return d && Array.isArray(d.tags) && d.tags.length > 0 ? bakaVector(d.tags) : null;
  };
  const groupVec = (g: SeriesGroup): TagVector | null => {
    for (const k of [g.key, ...g.hits.map((h) => normalizeTitle(h.title))]) {
      const v = bakaVecFor(k);
      if (v) return v;
    }
    return null;
  };
  /**
   * Looks series up on MangaBaka in the background, one at a time (its limits are per minute), so the next
   * For you or Similar has their tags. Stops for this round when MangaBaka doesn't answer.
   */
  const bakaPending = new Map<string, string>();
  let bakaRunning = false;
  function enrichBaka(items: { key: string; title: string }[], max = 20): void {
    let added = 0;
    for (const it of items) {
      if (added >= max) break;
      if (!it.key || !it.title || bakaPending.has(it.key) || store.bakaLink(it.key)) continue;
      bakaPending.set(it.key, it.title);
      added++;
    }
    if (bakaRunning || bakaPending.size === 0) return;
    bakaRunning = true;
    void (async () => {
      try {
        for (const [key, title] of bakaPending) {
          bakaPending.delete(key);
          if (store.bakaLink(key)) continue;
          const anilistId = store.anilistMeta([key]).get(key)?.anilistId ?? null;
          const hit = await findOnBaka(baka, [title], anilistId);
          const series = hit ? await baka.series(hit.id) : null;
          store.putBakaLink(key, series?.id ?? null, false, series);
        }
      } catch (err) {
        app.log.warn(err, "MangaBaka background lookups stopped for now");
        bakaPending.clear();
      } finally {
        bakaRunning = false;
      }
    })();
  }
  /** Multiplies a candidate's fit by how well its MangaBaka tags match your taste; undefined when there's nothing to go on. */
  /** A liked series' MangaBaka vector with its primary tags counting double. */
  function withPrimary(v: TagVector | null, l: LikedSeries): TagVector | null {
    if (!v || !l.primary?.length) return v;
    const data = store.bakaLink(normalizeTitle(l.title))?.data as BakaSeries | null | undefined;
    const names = new Set(l.primary.map((x) => x.toLowerCase()));
    const out = new Map(v);
    for (const t of data?.tags ?? []) {
      if (!names.has(t.name.toLowerCase())) continue;
      const k = t.path.split(">").map((p) => p.trim().toLowerCase()).filter(Boolean).join(">");
      const w = out.get(k);
      if (w !== undefined) out.set(k, w * 2);
    }
    return out;
  }
  function tasteBoost(liked: LikedSeries[], disliked: { titleKey: string }[]): ((g: SeriesGroup) => number) | undefined {
    enrichBaka(liked.filter((l) => l.mangaId !== FAVORITES_ID).map((l) => ({ key: normalizeTitle(l.title), title: l.title })));
    const items = [
      ...liked.map((l) => ({ weight: l.weight, vec: l.title ? withPrimary(bakaVecFor(normalizeTitle(l.title)), l) : null })),
      ...disliked.map((d) => ({ weight: -0.8, vec: bakaVecFor(d.titleKey) })),
    ].filter((x): x is { weight: number; vec: TagVector } => x.vec !== null);
    const taste = tasteVector(items);
    if (taste.size === 0) return undefined;
    return (g) => {
      const v = groupVec(g);
      return boostFrom(v ? cosine(taste, v) : null);
    };
  }
  /** Count of liked series with MangaBaka tags, part of For you's cache key so new tags bring a rebuild. */
  const bakaKnown = (liked: LikedSeries[]) => liked.filter((l) => l.title && bakaVecFor(normalizeTitle(l.title))).length;
  /** Queue the candidates of a finished list for MangaBaka lookups. */
  const enrichGroups = (groups: SeriesGroup[], max = 20) => enrichBaka(groups.map((g) => ({ key: g.key, title: g.hits[0]?.title ?? g.title })), max);

  /**
   * MangaBaka's own Similar series for this one (best first), found on your sources. Explicit ones are left
   * out unless this series is 18+. Also says which tags they share most, for the "Matched on" line.
   */
  /** Series carrying a MangaBaka tag, remembered for a week (the tag search is rate-limited). */
  async function bakaTagPool(tagId: number, rating?: string): Promise<BakaSeries[]> {
    const key = `mb_tag.${tagId}${rating ? `.${rating}` : ""}`;
    try {
      const c = JSON.parse(store.getSetting(key) ?? "null") as { at: number; list: BakaSeries[] } | null;
      if (c && Date.now() - c.at < 7 * 24 * 3600 * 1000) return c.list;
    } catch {
      // Ask again.
    }
    const list = await baka.byTag(tagId, 50, rating);
    store.setSetting(key, JSON.stringify({ at: Date.now(), list }));
    return list;
  }

  /** MangaBaka rates this series erotica or pornographic (the ordinary page leaves those out). */
  const explicitOnBaka = (g: SeriesGroup) => ctx.similar.EXPLICIT.has((store.bakaLink(g.key)?.data as BakaSeries | null | undefined)?.contentRating ?? "");

  /** MangaUpdates' reader recommendations for one of your series, through its MangaBaka match. Remembered a week. */
  async function updatesRecsFor(title: string): Promise<UpdatesRec[]> {
    const mbId = store.bakaLink(normalizeTitle(title))?.mbId;
    if (!mbId) return [];
    const key = `mu_recs.${mbId}`;
    try {
      const c = JSON.parse(store.getSetting(key) ?? "null") as { at: number; recs: UpdatesRec[] } | null;
      if (c && Date.now() - c.at < 7 * 24 * 3600 * 1000) return c.recs;
    } catch {
      // Ask again.
    }
    const recs = (await baka.updatesRecs(mbId)).slice(0, 20);
    store.setSetting(key, JSON.stringify({ at: Date.now(), recs }));
    return recs;
  }

  /**
   * Tags too broad to find neighbours by: reader demographics and who the lead is. Thousands of series carry
   * them, so a 50-title search on one returns the most popular of everything (Dan, Nov 24: "Matched mostly on
   * Seinen, Big Breasts, Male Lead" for a thin list).
   */
  const BROAD_TAG = /^(seinen|shou?nen|josei|shou?jo|kodomo|male lead|female lead|male protagonist|female protagonist|adult|mature|ecchi|smut|hentai|pornographic|erotica|manhwa|manhua|manga|webtoon|full colou?r|long strip)$/i;
  const broadTag = (t: BakaTag) => BROAD_TAG.test(t.name.trim()) || /^demographic/i.test(t.path) || (t.count !== undefined && t.count > 15000);

  /**
   * The tags that say most about a series: the most central first (core, then defining, then recurrent; MangaBaka's
   * own order within a rank), no genres, spoilers or broad tags. Not by rarity (Dan, Nov 25).
   */
  function tellingTags(s: BakaSeries, n: number) {
    const rank: Record<string, number> = { core: 0, defining: 1, recurrent: 2 };
    return s.tags
      .filter((t) => t.id !== undefined && !t.genre && !t.spoiler && t.weight in rank && !broadTag(t))
      .sort((a, b) => rank[a.weight] - rank[b.weight])
      .slice(0, n);
  }

  /**
   * Similar series by MangaBaka's detailed tags. The pool is MangaBaka's own "similar" list plus the series
   * carrying this one's most telling tags (one tag search each, narrowed to this series' content rating);
   * every candidate is ranked by how closely its whole weighted tag set matches this one (cosine), kept to
   * the same content rating, and the best are looked up on your sources until enough are found. Explicit
   * series get a bigger search: their neighbours are less often on any one source.
   */
  async function bakaSimilar(self: BakaSeries, opts: { scope: Scope; explicit: boolean; primary?: string[] }): Promise<{ groups: SeriesGroup[]; shared: string[]; stats: SimilarStats }> {
    const fits = (r: BakaSeries) => r.id !== self.id && (opts.explicit ? ctx.similar.EXPLICIT.has(r.contentRating ?? "") : !ctx.similar.EXPLICIT.has(r.contentRating ?? ""));
    const selfVec = bakaVector(self.tags);
    const pool = new Map<number, { series: BakaSeries; bonus: number }>();
    const listed = await baka.similar(self.id).catch(() => []);
    // MangaBaka's own list also weighs author and relations, so its picks get a small head start.
    for (const x of listed) if (fits(x.series)) pool.set(x.series.id, { series: x.series, bonus: 0.1 });
    // Your primary tags for this series, where MangaBaka has them, replace the automatic pick (Dan, Nov 24).
    const lower = new Set((opts.primary ?? []).map((n) => n.trim().toLowerCase()));
    const primaryTags = self.tags.filter((t) => t.id !== undefined && lower.has(t.name.toLowerCase()));
    const telling = primaryTags.length > 0 ? primaryTags : tellingTags(self, opts.explicit ? 5 : 4);
    const pNames = new Set(primaryTags.map((t) => t.name.toLowerCase()));
    const carries = (r: BakaSeries) => (pNames.size === 0 ? 0 : r.tags.filter((t) => pNames.has(t.name.toLowerCase())).length);
    // An explicit series searches its own rating; others search unfiltered and drop explicit ones below.
    const rating = opts.explicit ? (self.contentRating && ctx.similar.EXPLICIT.has(self.contentRating) ? self.contentRating : "pornographic") : undefined;
    for (const t of telling) {
      for (const r of await bakaTagPool(t.id!, rating).catch(() => [] as BakaSeries[])) if (fits(r) && !pool.has(r.id)) pool.set(r.id, { series: r, bonus: 0 });
    }
    // With primary tags, the ones carrying more of them come first; closeness on every tag orders the rest.
    const ranked = [...pool.values()]
      .map((x) => ({ ...x, score: cosine(selfVec, bakaVector(x.series.tags)) + x.bonus, p: carries(x.series) }))
      .filter((x) => x.score > 0.12 || x.p > 0)
      .sort((a, b) => b.p - a.p || b.score - a.score);
    // Remember these records, so their tags and rating are known later without another lookup.
    for (const { series } of ranked) {
      const k = normalizeTitle(series.title);
      if (k && !store.bakaLink(k)) store.putBakaLink(k, series.id, false, series);
    }
    // Most won't be on your sources; look through the best, four at a time, until enough are found.
    const [budget, enough] = opts.explicit ? [60, 16] : [30, 12];
    const out: SeriesGroup[] = [];
    const found: BakaSeries[] = [];
    const wanted = ranked.slice(0, budget);
    let tried = 0;
    for (let i = 0; i < wanted.length && out.length < enough; i += 4) {
      const slice = wanted.slice(i, i + 4);
      tried += slice.length;
      const batch = await Promise.all(
        slice.map((x) => findOnSources(config, store, { id: x.series.id, titles: x.series.titles }, { fetchImpl, scope: opts.scope, onResult: report }, "baka_match").then((g) => ({ g, s: x.series }), () => null)),
      );
      for (const b of batch) {
        if (!b?.g || out.some((o) => o.key === b.g!.key)) continue;
        out.push(b.g);
        found.push(b.s);
        // The group's own key may differ from MangaBaka's title; remember the record under it too.
        if (!store.bakaLink(b.g.key)) store.putBakaLink(b.g.key, b.s.id, false, b.s);
      }
    }
    // "Matched on": this series' specific tags that the found ones share most.
    const names = new Set(self.tags.filter((t) => !t.genre && !t.spoiler && !broadTag(t)).map((t) => t.name));
    const counts = new Map<string, number>();
    for (const f of found) for (const t of f.tags) if (names.has(t.name)) counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
    const shared = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
    const stats = { telling: telling.map((t) => t.name), listed: listed.length, pool: pool.size, ranked: ranked.length, tried, found: out.length };
    if (primaryTags.length > 0) return { groups: out, shared: primaryTags.map((t) => t.name), stats };
    return { groups: out, shared: shared.length ? shared : telling.map((t) => t.name), stats };
  }

  app.get<{ Querystring: { q?: string } }>("/api/mangabaka/tags", async (req, reply) => {
    const q = (req.query.q ?? "").trim();
    if (q.length < 2) return { tags: [] };
    try {
      return { tags: await baka.searchTags(q) };
    } catch {
      return reply.code(502).send({ error: "Couldn't reach MangaBaka." });
    }
  });

  /**
   * Browsing by MangaBaka tags (Dan, Nov 24: "allow direct filtering on MangaBaka tags"). MangaBaka is asked
   * for series with the first tag (one page of 30; its search can't AND tags), the records are kept when
   * they also carry every other tag and any source genres picked alongside (by name), and fit the page's
   * rating (the 18+ page: erotica/pornographic only; elsewhere: neither). Then each is looked up on your
   * sources by title, four at a time. Pages are kept an hour; tag pages and source matches for a week.
   */
  const mbBrowseCache = new Map<string, { at: number; value: Promise<SearchResult & { note?: string }> }>();
  app.get<{ Querystring: { tag?: string | string[]; genre?: string | string[]; page?: string; adult?: string } }>("/api/mangabaka/browse", async (req, reply) => {
    const tags = ([] as string[]).concat(req.query.tag ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 6);
    const genres = ([] as string[]).concat(req.query.genre ?? []).map((g) => g.trim()).filter(Boolean).slice(0, 8);
    const adult = req.query.adult === "1";
    const page = pageOf(req.query.page);
    if (tags.length === 0) return reply.code(400).send({ error: "Pick a MangaBaka tag." });
    if (adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    const scope = scopeFor(req);
    const key = `${tags.join(",")}|${genres.map(canonKey).join(",")}|${adult}|${scope}|${page}`;
    const hit = mbBrowseCache.get(key);
    if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.value;
    const run = (async () => {
      const pull = async (rating?: string) => {
        const k = `mb_tagpage.${tags[0]}.${rating ?? "any"}.${page}`;
        try {
          const c = JSON.parse(store.getSetting(k) ?? "null") as { at: number; list: BakaSeries[] } | null;
          if (c && Date.now() - c.at < 7 * 24 * 3600 * 1000) return c.list;
        } catch {
          // Ask again.
        }
        const list = await baka.byTag(tags[0], 30, rating, page);
        store.setSetting(k, JSON.stringify({ at: Date.now(), list }));
        return list;
      };
      const lists = adult ? await Promise.all([pull("pornographic"), pull("erotica")]) : [await pull()];
      const seen = new Set<number>();
      const wantKeys = genres.map(canonKey);
      const records = lists.flat().filter((r) => {
        if (seen.has(r.id)) return false;
        seen.add(r.id);
        const explicit = ctx.similar.EXPLICIT.has(r.contentRating ?? "");
        if (adult ? !explicit : explicit) return false;
        const ids = new Set(r.tags.map((t) => t.id));
        const names = new Set(r.tags.map((t) => canonKey(t.name)));
        return tags.slice(1).every((t) => ids.has(t)) && wantKeys.every((g) => names.has(g));
      });
      for (const r of records) {
        const k = normalizeTitle(r.title);
        if (k && !store.bakaLink(k)) store.putBakaLink(k, r.id, false, r);
      }
      const groups: SeriesGroup[] = [];
      for (let i = 0; i < records.length; i += 4) {
        const batch = await Promise.all(
          records.slice(i, i + 4).map((r) => findOnSources(config, store, { id: r.id, titles: r.titles }, { fetchImpl, scope, onResult: report }, "baka_match").catch(() => null)),
        );
        for (const g of batch) if (g && !groups.some((x) => x.key === g.key)) groups.push(g);
      }
      const shown = await ctx.similar.withoutHidden(groups);
      return {
        groups: shown,
        failed: [],
        searched: 0,
        note: records.length > 0 ? `${shown.length} of ${records.length} MangaBaka series on this page found on your sources.` : undefined,
        // More pages exist while MangaBaka filled this one.
        more: lists.some((l) => l.length >= 30),
      } as SearchResult & { note?: string; more: boolean };
    })();
    mbBrowseCache.set(key, { at: Date.now(), value: run });
    run.catch(() => mbBrowseCache.delete(key));
    try {
      // Titles you marked 18+ stay off the ordinary page; the cached answer is filtered each time it's served.
      return ctx.adult.withoutMarked(await run, adult);
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Couldn't reach MangaBaka." });
    }
  });

  app.get<{ Params: { id: string }; Querystring: { refresh?: string } }>("/api/manga/:id/mangabaka", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    return bakaFor(id, req.query.refresh === "1").catch(() => reply.code(502).send({ error: "Couldn't read this series from its source." }));
  });
  /** Pick the MangaBaka entry by hand (mbId), say it isn't there (null), or go back to automatic (DELETE). */
  app.put<{ Params: { id: string }; Body: { mbId?: unknown } }>("/api/manga/:id/mangabaka", async (req, reply) => {
    const id = Number(req.params.id);
    const mbId = req.body?.mbId;
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    if (mbId !== null && !(Number.isInteger(mbId) && (mbId as number) > 0)) return reply.code(400).send({ error: "Pick a MangaBaka entry." });
    const manga = await ctx.series.detailsFor(id).catch(() => null);
    if (!manga) return reply.code(502).send({ error: "Couldn't read this series from its source." });
    const key = normalizeTitle(manga.title);
    if (mbId === null) {
      store.putBakaLink(key, null, true, null);
      return { status: "none-manual", match: null };
    }
    const series = await baka.series(mbId as number).catch(() => undefined);
    if (series === undefined) return reply.code(502).send({ error: "Couldn't reach MangaBaka." });
    if (series === null) return reply.code(404).send({ error: "MangaBaka has no entry with that number." });
    store.putBakaLink(key, series.id, true, series);
    return { status: "matched", match: bakaView(series, true) };
  });
  app.delete<{ Params: { id: string } }>("/api/manga/:id/mangabaka", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    const manga = await ctx.series.detailsFor(id).catch(() => null);
    if (!manga) return reply.code(502).send({ error: "Couldn't read this series from its source." });
    store.clearBakaLink(normalizeTitle(manga.title));
    return bakaFor(id, true);
  });
  app.get<{ Querystring: { q?: string } }>("/api/mangabaka/search", async (req, reply) => {
    const q = (req.query.q ?? "").trim();
    if (!q) return { hits: [] };
    // A pasted address or number looks that entry up directly.
    const direct = /^(?:(?:www\.)?mangabaka\.(?:org|dev)\/(?:series\/)?)?(\d{1,9})\/?$/.exec(q.replace(/^https?:\/\//, ""));
    try {
      if (direct) {
        const s = await baka.series(Number(direct[1]));
        return { hits: s ? [{ id: s.id, title: s.title, titles: s.titles.slice(0, 4), type: s.type, year: s.year, url: bakaUrl(s.id) }] : [] };
      }
      const hits = await baka.search(q);
      return { hits: hits.map((h) => ({ id: h.id, title: h.title, titles: h.titles.slice(0, 4), type: h.type, year: h.year, url: bakaUrl(h.id) })) };
    } catch {
      return reply.code(502).send({ error: "Couldn't reach MangaBaka." });
    }
  });

  return { bakaKnown, tasteBoost, enrichGroups, explicitOnBaka, updatesRecsFor, bakaFor, groupVec, bakaSimilar };
}
