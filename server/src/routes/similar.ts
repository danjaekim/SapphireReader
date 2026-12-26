import { type EngineSource, listSources, normalizeTitle, type Scope, type SeriesGroup } from "../search.js";
import type { BakaSeries } from "../mangabaka.js";
import { parseDescription } from "../description.js";
import { bakaVector, boostFrom, cosine } from "../bakatags.js";
import { canonKey } from "../genres.js";
import { commonFactor, primaryBrowse, similarTo } from "../discover.js";
import type { AppContext } from "./context.js";

export type FacetRow = { label: string; value: string; groups: SeriesGroup[] };

export type PrimaryInfo = { tags: string[]; matchedAll: boolean; subsets: { tags: string[]; groups: SeriesGroup[] }[] };

export interface Similar {
  similarCache: Map<string, { at: number; groups: unknown[]; basedOn: string[]; primary?: PrimaryInfo; facetRows?: FacetRow[]; }>;
  withoutHidden: (groups: SeriesGroup[]) => Promise<SeriesGroup[]>;
  EXPLICIT: Set<string>;
}

export function similarRoutes(ctx: AppContext): Similar {
  const { app, config, store, fetchImpl, scopeFor, report } = ctx;

  const similarCache = new Map<string, { at: number; groups: unknown[]; basedOn: string[]; primary?: PrimaryInfo; facetRows?: FacetRow[] }>();
  /** Similar series fill whole rows, so ones with a hidden tag are taken out here rather than on the card. */
  async function withoutHidden(groups: SeriesGroup[]): Promise<SeriesGroup[]> {
    const gone = await ctx.taste.withHiddenTags(groups.map((g) => g.hits[0].mangaId)).catch(() => new Set<number>());
    return gone.size === 0 ? groups : groups.filter((g) => !gone.has(g.hits[0].mangaId));
  }

  /**
   * Whether each suggested series is explicit: its MangaBaka rating where known (erotica/pornographic), else
   * any listing on an 18+ source, marked 18+, classified adult, or carrying an adult tag. Unknown = null.
   */
  const EXPLICIT = new Set(["erotica", "pornographic"]);
  const ADULT_TAGS = new Set(["adult", "hentai", "smut", "erotica", "pornographic", "porn", "uncensored", "sexual violence"]);
  async function groupRatings(groups: SeriesGroup[]): Promise<Map<string, "explicit" | "clean" | null>> {
    const sources = await listSources(config, fetchImpl).catch(() => [] as EngineSource[]);
    const adultSources = new Set(sources.filter((x) => x.isNsfw).map((x) => x.id));
    const classified = store.seriesAdult(groups.flatMap((g) => g.hits.map((h) => h.mangaId)));
    const out = new Map<string, "explicit" | "clean" | null>();
    for (const g of groups) {
      // Your own mark on the title wins over MangaBaka's rating and the source.
      const marks = [g.title, ...g.hits.map((h) => h.title)].map((t) => store.adultMark(t));
      if (marks.includes(true) || marks.includes(false)) {
        out.set(g.key, marks.includes(true) ? "explicit" : "clean");
        continue;
      }
      const mb = (store.bakaLink(normalizeTitle(g.title))?.data as BakaSeries | null | undefined)?.contentRating ?? null;
      if (mb) {
        out.set(g.key, EXPLICIT.has(mb) ? "explicit" : "clean");
        continue;
      }
      const explicit =
        g.hits.some((h) => adultSources.has(h.sourceId) || store.adultMark(h.title) === true || classified.get(h.mangaId) === true) ||
        g.hits.some((h) => (store.seriesTags(h.mangaId) ?? []).some((t) => ADULT_TAGS.has(t.trim().toLowerCase())));
      const clean = !explicit && g.hits.some((h) => store.adultMark(h.title) === false || classified.get(h.mangaId) === false);
      out.set(g.key, explicit ? "explicit" : clean ? "clean" : null);
    }
    return out;
  }

  // Names in a gallery-style description that other series share: the work parodied, the circle, the characters.
  const FACET_ROWS: Record<string, string> = { Parodies: "Same parody", Groups: "Same group", Characters: "Same character" };
  /**
   * Rows of series sharing this one's parody, group or character (Dan, Nov 24), found by searching your
   * sources for the name. Primary ones first, then the first parody and group; characters only when you
   * picked one (names alone are noisy). At most three rows.
   */
  async function facetRowsFor(about: ReturnType<typeof parseDescription>, primaryLower: Set<string>, scope: Scope, selfKey: string, selfId: number): Promise<FacetRow[]> {
    const facets = (about.facets ?? []).filter((f) => f.label in FACET_ROWS);
    const picks: { label: string; value: string }[] = [];
    const add = (label: string, value: string) => {
      if (!picks.some((p) => p.value.toLowerCase() === value.toLowerCase())) picks.push({ label, value });
    };
    for (const f of facets) for (const v of f.values) if (primaryLower.has(v.toLowerCase())) add(f.label, v);
    for (const label of ["Parodies", "Groups"]) {
      const v = facets.find((f) => f.label === label)?.values[0];
      if (v) add(label, v);
    }
    const rows = await Promise.all(
      picks.slice(0, 3).map(async (p) => {
        const r = await ctx.collections.searchFor(p.value, scope).catch(() => null);
        const groups = (r?.groups ?? []).filter((g) => g.key !== selfKey && !g.hits.some((h) => h.mangaId === selfId)).slice(0, 18);
        return { label: FACET_ROWS[p.label], value: p.value, groups };
      }),
    );
    return rows.filter((r) => r.groups.length > 0);
  }

  app.get<{ Params: { id: string }; Querystring: { debug?: string; tags?: string } }>("/api/manga/:id/similar", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    try {
      const manga = await ctx.series.detailsFor(id);
      const scope = scopeFor(req);
      // ?tags=a|b tries a subset of the primary tags (the "try with fewer" options) without saving it.
      const override = typeof req.query.tags === "string" ? req.query.tags.split("|").map((t) => t.trim()).filter(Boolean).slice(0, 8) : null;
      const primary = override ?? ctx.taste.primaryTagsOf(manga.title);
      const key = `${id}|${scope}|${primary.join("|")}`;
      const debug = req.query.debug === "1";
      const finish = async (c: { groups: unknown[]; basedOn: string[]; primary?: PrimaryInfo; facetRows?: FacetRow[] }) => {
        const split = ctx.merges.splitSame(manga.title, c.groups as SeriesGroup[]);
        // Entries of its own collection have the strip further up.
        const parts = ctx.collections.idsWith(id);
        const other = (g: SeriesGroup) => !g.hits.some((h) => parts.has(h.mangaId));
        const shown = await withoutHidden(split.groups.filter(other));
        const shownKeys = new Set(shown.map((g) => g.key));
        const facetRows = [];
        for (const r of c.facetRows ?? []) {
          // A series already in the main grid isn't repeated in a row below it.
          const groups = (await withoutHidden(r.groups.filter(other))).filter((g) => !shownKeys.has(g.key));
          if (groups.length > 0) facetRows.push({ ...r, groups });
        }
        const primaryOut = c.primary
          ? { ...c.primary, subsets: await Promise.all(c.primary.subsets.map(async (x) => ({ tags: x.tags, groups: await withoutHidden(x.groups) }))) }
          : undefined;
        return { groups: shown, basedOn: c.basedOn, sameSeries: split.sameSeries, ...(primaryOut ? { primary: primaryOut } : {}), facetRows };
      };
      const cached = similarCache.get(key);
      if (cached && !debug && Date.now() - cached.at < 60 * 60 * 1000) return await finish(cached);
      // MangaBaka's view of this series (remembered, so usually instant) sharpens the ranking and adds its own picks.
      const mb = await ctx.mangabaka.bakaFor(id, false).catch(() => null);
      const self = mb?.match ? (store.bakaLink(normalizeTitle(manga.title))?.data as BakaSeries | null) : null;
      const selfVec = self ? bakaVector(self.tags) : null;
      const selfAdult = await ctx.sources.adultFor(manga.sourceId, manga.title).catch(() => false);
      const selfExplicit = self?.contentRating ? EXPLICIT.has(self.contentRating) : selfAdult;
      const selfKey = normalizeTitle(manga.title);
      const description = await ctx.merges.shownDescription(manga).catch(() => manga.description);
      const about = parseDescription(description, manga.title);
      // Primary tags, split by where they can be matched: the sites' genres, MangaBaka's tags, or a parody/group/character name.
      const genreNames = new Map([...manga.genre, ...(about.tags ?? [])].map((g) => [canonKey(g), g] as const));
      const primaryGenres = primary.filter((t) => genreNames.has(canonKey(t))).map((t) => genreNames.get(canonKey(t))!);
      const primaryLower = new Set(primary.map((t) => t.toLowerCase()));
      const selfImportance = ctx.taste.importanceFor(manga.title).importance;
      const boost = selfVec ? (g: SeriesGroup) => { const v = ctx.mangabaka.groupVec(g); return boostFrom(v ? cosine(selfVec, v) : null); } : undefined;
      const sourceSide = async () => {
        const prim = primaryGenres.length > 0 ? await primaryBrowse(config, manga.title, primaryGenres, { fetchImpl, onResult: report, scope, selfId: id, boost }) : null;
        if (prim && prim.groups.length > 0) return { groups: prim.groups, basedOn: prim.matchedAll ? primaryGenres : prim.subsets[0].tags, prim };
        // No primary genres, or nothing at all found with them: the automatic pick.
        const auto = await similarTo(config, manga.title, manga.genre, {
          fetchImpl,
          onResult: report,
          scope,
          selfId: id,
          // Its own tags count by how central they are to it (MangaBaka's ranks), not by rarity (Dan, Nov 25).
          knowledge: { weight: (t) => selfImportance(t) * commonFactor(t), tagsOf: (m) => store.seriesTags(m) },
          boost,
        });
        return { ...auto, prim };
      };
      const [source, fromBaka, rawFacetRows] = await Promise.all([
        sourceSide(),
        self ? ctx.mangabaka.bakaSimilar(self, { scope, explicit: selfExplicit, primary }).catch(() => ({ groups: [] as SeriesGroup[], shared: [] as string[], stats: null })) : Promise.resolve({ groups: [] as SeriesGroup[], shared: [] as string[], stats: null }),
        facetRowsFor(about, primaryLower, scope, selfKey, id).catch(() => [] as FacetRow[]),
      ]);
      // MangaBaka's picks lead (they share this series' specific tags, not just its broad genres). After them
      // come the genre-based ones, closest first, leaving out any MangaBaka knows to share almost nothing.
      const groups: SeriesGroup[] = [];
      const seenKeys = new Set<string>([selfKey]);
      const unrelated = (g: SeriesGroup) => {
        if (!selfVec || fromBaka.groups.length === 0 || source.prim?.groups.length) return false;
        const v = ctx.mangabaka.groupVec(g);
        return v !== null && cosine(selfVec, v) < 0.08;
      };
      // Explicit series suggest explicit series, and the rest don't suggest explicit ones (Dan, Nov 24).
      const subsetGroups = (source.prim?.subsets ?? []).flatMap((x) => x.groups);
      const ratings = await groupRatings([...fromBaka.groups, ...source.groups, ...rawFacetRows.flatMap((r) => r.groups), ...subsetGroups]);
      const fits = (g: SeriesGroup) => {
        const r = ratings.get(g.key) ?? null;
        return selfExplicit ? r === "explicit" : r !== "explicit";
      };
      for (const g of [...fromBaka.groups, ...source.groups.filter((g) => !unrelated(g))].filter(fits)) {
        if (seenKeys.has(g.key) || g.hits.some((h) => h.mangaId === id)) continue;
        seenKeys.add(g.key);
        groups.push(g);
      }
      const usedPrimary = primary.length > 0 && (source.prim?.groups.length || fromBaka.shared.some((n) => primaryLower.has(n.toLowerCase())));
      const basedOn = usedPrimary
        ? [...new Set([...(source.prim?.groups.length ? source.basedOn : []), ...fromBaka.shared.filter((n) => primaryLower.has(n.toLowerCase()))])]
        : fromBaka.groups.length > 0 && fromBaka.shared.length > 0
          ? fromBaka.shared
          : source.basedOn;
      const primaryInfo: PrimaryInfo | undefined =
        primary.length > 0
          ? {
              tags: primary,
              matchedAll: primaryGenres.length === 0 || source.prim?.matchedAll === true,
              subsets: (source.prim?.subsets ?? []).map((x) => ({ tags: x.tags, groups: x.groups.filter(fits) })).filter((x) => x.groups.length > 0),
            }
          : undefined;
      const facetRows = rawFacetRows.map((r) => ({ ...r, groups: r.groups.filter(fits) })).filter((r) => r.groups.length > 0);
      ctx.mangabaka.enrichGroups(source.groups, 12);
      const entry = { at: Date.now(), groups, basedOn, primary: primaryInfo, facetRows };
      if (groups.length > 0 || facetRows.length > 0) similarCache.set(key, entry);
      const result = await finish(entry);
      // ?debug=1 says how the list was built, for checking against live MangaBaka and sources.
      if (debug) {
        return {
          ...result,
          debug: {
            mangabaka: self ? { id: self.id, rating: self.contentRating, tags: self.tags.length, withIds: self.tags.filter((t) => t.id !== undefined).length } : null,
            explicit: selfExplicit,
            primary: { all: primary, genres: primaryGenres },
            baka: fromBaka.stats,
            genre: { found: source.groups.length, kept: source.groups.filter((g) => !unrelated(g) && fits(g)).length },
            facets: rawFacetRows.map((r) => ({ value: r.value, found: r.groups.length })),
          },
        };
      }
      return result;
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Couldn't find similar series." });
    }
  });

  return { similarCache, withoutHidden, EXPLICIT };
}
