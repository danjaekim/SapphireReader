import { FAVORITES_ID, FAVORITES_WEIGHT, type LikedSeries } from "../discover.js";
import { normalizeTitle, type SeriesGroup } from "../search.js";
import { canonKey, canonLabel } from "../genres.js";
import type { BakaSeries } from "../mangabaka.js";
import { type AppContext } from "./context.js";

export interface Taste {
  primaryTagsOf: (title: string) => string[];
  hiddenTags: () => string[];
  withHiddenTags: (ids: number[]) => Promise<Set<number>>;
  tasteSignals: (adult: boolean) => LikedSeries[];
  flatWeight: () => number;
  candidateImportance: (g: SeriesGroup) => ((tag: string) => number) | null;
  importanceFor: (title: string) => { importance: (tag: string) => number; primary: string[]; known: boolean };
}

export function tasteRoutes(ctx: AppContext): Taste {
  const { app, store, gate } = ctx;

  // --- Hidden tags: series with any of these tags never show up in lists ----------------------------
  function tagSetting(key: string): string[] {
    try {
      const v = JSON.parse(store.getSetting(key) ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((t): t is string => typeof t === "string" && t.trim().length > 0) : [];
    } catch {
      return [];
    }
  }
  /** One entry per genre, however it was typed ("BL", "Yaoi" and "Boys' Love" are the same one). */
  function cleanTags(raw: unknown): string[] | null {
    if (!Array.isArray(raw) || raw.some((t) => typeof t !== "string")) return null;
    const seen = new Set<string>();
    const tags: string[] = [];
    for (const t of raw as string[]) {
      const name = canonLabel(t.trim()).slice(0, 60);
      const key = canonKey(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      tags.push(name);
    }
    return tags.slice(0, 100);
  }
  const hiddenTags = () => tagSetting("hidden_tags");
  app.get("/api/settings/hidden-tags", async () => ({ tags: hiddenTags() }));
  app.put<{ Body: { tags?: unknown } }>("/api/settings/hidden-tags", async (req, reply) => {
    const tags = cleanTags(req.body?.tags);
    if (!tags) return reply.code(400).send({ error: "tags is a list of names." });
    store.setSetting("hidden_tags", JSON.stringify(tags));
    ctx.similar.similarCache.clear();
    return { tags: hiddenTags() };
  });

  // --- Favorite tags: count strongly toward "For you". The 18+ page keeps its own list. -------------
  const favoriteTags = (adult: boolean) => tagSetting(adult ? "favorite_tags.adult" : "favorite_tags");
  app.get<{ Querystring: { adult?: string } }>("/api/settings/favorite-tags", async (req, reply) => {
    const adult = req.query.adult === "1";
    if (adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    return { tags: favoriteTags(adult) };
  });
  app.put<{ Querystring: { adult?: string }; Body: { tags?: unknown } }>("/api/settings/favorite-tags", async (req, reply) => {
    const adult = req.query.adult === "1";
    if (adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    const tags = cleanTags(req.body?.tags);
    if (!tags) return reply.code(400).send({ error: "tags is a list of names." });
    store.setSetting(adult ? "favorite_tags.adult" : "favorite_tags", JSON.stringify(tags));
    return { tags: favoriteTags(adult) };
  });
  // --- Primary tags: the few tags you say a series is really about; Similar matches on them first. ------
  const primaryKey = (title: string) => `primary_tags.${normalizeTitle(title)}`;
  function primaryTagsOf(title: string): string[] {
    return tagSetting(primaryKey(title));
  }

  app.put<{ Params: { id: string }; Body: { tags?: unknown } }>("/api/manga/:id/primary-tags", async (req, reply) => {
    const id = Number(req.params.id);
    const raw = req.body?.tags;
    if (!Number.isInteger(id) || id < 0 || !Array.isArray(raw) || raw.some((t) => typeof t !== "string")) return reply.code(400).send({ error: "tags is a list of names." });
    const manga = await ctx.series.detailsFor(id).catch(() => null);
    if (!manga) return reply.code(502).send({ error: "Couldn't read this series from its source." });
    // Kept as written (character and parody names aren't genres), one per name, at most eight.
    const seen = new Set<string>();
    const tags: string[] = [];
    for (const t of raw as string[]) {
      const name = t.trim().slice(0, 80);
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      tags.push(name);
    }
    if (tags.length > 8) return reply.code(400).send({ error: "Pick at most 8 primary tags." });
    store.setSetting(primaryKey(manga.title), JSON.stringify(tags));
    for (const k of [...ctx.similar.similarCache.keys()]) if (k.startsWith(`${id}|`)) ctx.similar.similarCache.delete(k);
    // You just said what this series is about: For you rebuilds on the next visit instead of waiting out its 3h gap.
    ctx.recs.forgetRecs();
    return { tags };
  });

  /**
   * What "For you" learns from: the series you like, plus your favorite tags as one stand-in series
   * that counts as much as a few liked ones (it has no id or title, so rows from it say "favorite tags").
   */
  /**
   * How central each tag is to one of your series: a primary tag 3, then MangaBaka's rank for it (core 2,
   * defining 1.5, recurrent 1, incidental 0.6; a source tag MangaBaka doesn't list 0.8), else 1.
   */
  const IMPORTANCE: Record<string, number> = { core: 2, defining: 1.5, recurrent: 1, incidental: 0.6, unweighted: 0.8 };
  function importanceFor(title: string): { importance: (tag: string) => number; primary: string[]; known: boolean } {
    const primary = primaryTagsOf(title);
    const pKeys = new Set(primary.map(canonKey));
    const data = store.bakaLink(normalizeTitle(title))?.data as BakaSeries | null | undefined;
    const mb = new Map<string, number>();
    for (const t of data?.tags ?? []) if (!t.spoiler) mb.set(canonKey(t.name), Math.max(mb.get(canonKey(t.name)) ?? 0, IMPORTANCE[t.weight] ?? 1));
    const hasMb = mb.size > 0;
    return {
      primary,
      known: hasMb || primary.length > 0,
      importance: (tag) => {
        const k = canonKey(tag);
        return pKeys.has(k) ? 3 : (mb.get(k) ?? (hasMb ? 0.8 : 1));
      },
    };
  }
  /** Recommendations weigh tags by how central they are to your series, not by how rare they are (Dan, Nov 24). */
  const flatWeight = () => 1;
  /** The same for a suggested series: how central each of its tags is to it, or null when Sapphire doesn't know. */
  function candidateImportance(g: SeriesGroup): ((tag: string) => number) | null {
    for (const title of [g.title, ...g.hits.map((h) => h.title)]) {
      const i = importanceFor(title);
      if (i.known) return i.importance;
    }
    return null;
  }
  function tasteSignals(adult: boolean): LikedSeries[] {
    const liked = store.likedSeries(adult).map((l) => {
      const imp = importanceFor(l.title);
      // Primary tags count even when the source doesn't list them (MangaBaka tags, description tags).
      const have = new Set(l.tags.map(canonKey));
      return { ...l, ...imp, tags: [...l.tags, ...imp.primary.filter((t) => !have.has(canonKey(t)))] };
    });
    const favs = favoriteTags(adult);
    return favs.length > 0 ? [...liked, { mangaId: FAVORITES_ID, title: "", tags: favs, weight: FAVORITES_WEIGHT }] : liked;
  }

  /**
   * Which of these series carry a hidden tag. Tags already seen are used as they are; the rest are
   * read from the source once (a few at a time) and remembered for next time.
   */
  async function withHiddenTags(ids: number[]): Promise<Set<number>> {
    const out = new Set<number>();
    const blocked = new Set(hiddenTags().map(canonKey));
    if (blocked.size === 0 || ids.length === 0) return out;
    const hit = (tags: string[]) => tags.some((t) => blocked.has(canonKey(t)));
    const queue: number[] = [];
    for (const id of ids) {
      const tags = store.seriesTags(id);
      if (tags && tags.length > 0) {
        if (hit(tags)) out.add(id);
      } else queue.push(id);
    }
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          try {
            const tags = (await ctx.series.detailsFor(id)).genre ?? [];
            if (tags.length > 0) store.recordSeriesTags(id, tags);
            if (hit(tags)) out.add(id);
          } catch {
            // Unknown tags: leave it showing.
          }
        }
      }),
    );
    return out;
  }

  return { primaryTagsOf, hiddenTags, withHiddenTags, tasteSignals, flatWeight, candidateImportance, importanceFor };
}
