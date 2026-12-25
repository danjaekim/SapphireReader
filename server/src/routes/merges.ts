import { displayTitle, listSources, type MangaDetails, normalizeTitle, primaryDescription, rawTitleKey, type SeriesGroup, setTitleAliases } from "../search.js";
import { parseDescription } from "../description.js";
import { pairKey, shownKey, splitVersion, suggestMerges } from "../mergehints.js";
import { looksCluttered } from "../titles.js";
import type { AppContext } from "./context.js";

export interface Merges {
  refreshAliases: () => void;
  mergedWith: (title: string) => { key: string; title: string; mangaId: number | null; version: string | null; canon: boolean; own: boolean; primary: boolean; shows: { title: boolean; cover: boolean; description: boolean; }; }[];
  sameVersion: (a: string | null | undefined, b: string | null | undefined) => boolean;
  shownDescription: (manga: MangaDetails) => Promise<string | null>;
  preferredVersionFor: (title: string, ids: number[]) => string | null;
  splitSame: (selfTitle: string, groups: SeriesGroup[]) => { groups: SeriesGroup[]; sameSeries: { mangaId: number; title: string; sourceName: string; label: string | null; selfLabel: string | null }[] };
}

export function mergesRoutes(ctx: AppContext): Merges {
  const { app, config, store, fetchImpl, gate } = ctx;

  // ---- Merged titles: differently named listings of the same series count as one ----------------
  /**
   * Every name of a merged series (empty when it isn't merged): the canonical one first, which one it's
   * shown as (primary), and which is this source's own.
   */
  function mergedWith(title: string) {
    const canon = normalizeTitle(title);
    if (store.mergedNames(canon).length === 0) return [];
    const own = rawTitleKey(title);
    const shown = store.titlePrimaries().get(canon);
    const all = store.listings(canon);
    return all.map((n) => ({
      key: n.key,
      title: n.title,
      mangaId: n.mangaId,
      version: n.mangaId !== null ? store.versionOf(n.mangaId) : null,
      canon: n.key === canon,
      own: n.key === own,
      primary: n.title === (shown?.title ?? all[0]?.title),
      // Where the name, the cover and the description each come from (description: only when one was chosen).
      shows: {
        title: n.title === (shown?.title ?? all[0]?.title),
        cover: n.mangaId !== null && n.mangaId === (shown?.mangaId ?? all[0]?.mangaId),
        description: shown?.descMangaId != null && n.mangaId === shown.descMangaId,
      },
    }));
  }
  // ---- Versions (Uncensored, Censored, Colored…) of one series ------------------------------------
  function sameVersion(a: string | null | undefined, b: string | null | undefined): boolean {
    return (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
  }
  /**
   * The version to stay on for a series: the one you chose, else "Uncensored" when one of its listings
   * carries that label, else none (every listing counts the same).
   */
  function preferredVersionFor(title: string, ids: number[]): string | null {
    const chosen = store.preferredVersion(normalizeTitle(title));
    if (chosen) return chosen;
    const labels = ids.map((i) => store.versionOf(i)).filter((l): l is string => !!l);
    return labels.find((l) => sameVersion(l, "uncensored")) ?? null;
  }

  /** The description to show: a merged series can take it from another of its listings. */
  async function shownDescription(manga: MangaDetails): Promise<string | null> {
    const from = primaryDescription(manga.title);
    if (from !== null && from !== manga.id) {
      const other = await ctx.series.detailsFor(from).catch(() => null);
      if (other?.description?.trim()) return other.description;
    }
    return manga.description;
  }
  /**
   * Hands search grouping the merges, how each merged series is shown, and which of its listings are in the
   * version you prefer (so a result opens the Uncensored copy, not whichever site answered first).
   */
  function refreshAliases() {
    const primaries = store.titlePrimaries();
    const preferred = new Map<string, number[]>();
    for (const [key, p] of primaries) {
      const ids = store.listings(key).map((n) => n.mangaId).filter((x): x is number => x !== null);
      const want = preferredVersionFor(p.title, ids);
      if (!want) continue;
      const inIt = ids.filter((i) => sameVersion(store.versionOf(i), want));
      // The main listing first, so it wins a tie.
      if (inIt.length) preferred.set(key, inIt.sort((a, b) => Number(b === p.mangaId) - Number(a === p.mangaId)));
    }
    setTitleAliases(store.titleAliases(), primaries, preferred);
  }
  const mergesChanged = () => {
    refreshAliases();
    ctx.recs.forgetRecs();
    ctx.similar.similarCache.clear();
    ctx.series.chapterCache.clear();
  };
  /**
   * The name this series goes by, for merge changes that only need its title: the name Sapphire last saw it under
   * (no site call, so a slow or blocked source can't make unmerging fail), else read from the source.
   */
  async function titleForMerge(id: number): Promise<{ title: string } | null> {
    const known = store.knownTitle(id);
    if (known) return { title: known };
    return ctx.series.detailsFor(id).catch(() => null);
  }
  // Merge another listing (by its title) into this series.
  app.post<{ Params: { id: string }; Body: { title?: unknown; mangaId?: unknown } }>("/api/manga/:id/merge", async (req, reply) => {
    const id = Number(req.params.id);
    const other = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    if (!Number.isInteger(id) || id < 0 || !other) return reply.code(400).send({ error: "Needs the series and the title to merge." });
    const manga = await titleForMerge(id);
    if (!manga) return reply.code(502).send({ error: "Couldn't read this series from its source." });
    const canon = normalizeTitle(manga.title);
    const aliasKey = rawTitleKey(other);
    if (!aliasKey || normalizeTitle(other) === canon) return { mergedWith: mergedWith(manga.title) };
    // The series' current name stays the main one; if it's itself merged into another, that one does.
    const otherId = Number.isInteger(req.body?.mangaId) ? (req.body!.mangaId as number) : null;
    // This series' own id is the canonical listing's when this is that listing.
    const canonId = rawTitleKey(manga.title) === canon ? id : null;
    // Anything already merged under the other title follows it.
    const otherCanon = normalizeTitle(other);
    if (otherCanon !== aliasKey) {
      const oc = store.canonOf(otherCanon);
      store.mergeTitles(otherCanon, oc?.title ?? other, canon, store.canonTitle(canon) ?? manga.title, { alias: oc?.mangaId ?? null, canon: canonId });
    }
    store.mergeTitles(aliasKey, other, canon, store.canonTitle(canon) ?? manga.title, { alias: otherId, canon: canonId });
    mergesChanged();
    return { mergedWith: mergedWith(manga.title) };
  });
  // Show a merged series as one of its names (and that listing's cover).
  app.put<{ Params: { id: string }; Body: { key?: unknown } }>("/api/manga/:id/merge/primary", async (req, reply) => {
    const id = Number(req.params.id);
    const key = typeof req.body?.key === "string" ? req.body.key : "";
    if (!Number.isInteger(id) || id < 0 || !key) return reply.code(400).send({ error: "Needs the series and the name." });
    const manga = await titleForMerge(id);
    if (!manga) return reply.code(502).send({ error: "Couldn't read this series from its source." });
    store.setPrimary(normalizeTitle(manga.title), key);
    mergesChanged();
    return { mergedWith: mergedWith(manga.title), title: displayTitle(manga.title) };
  });
  // Choose where a merged series takes its name, cover and description from (each from any of its listings).
  app.put<{ Params: { id: string }; Body: { title?: unknown; cover?: unknown; description?: unknown } }>("/api/manga/:id/merge/display", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    const pick = { title: str(req.body?.title), cover: str(req.body?.cover), description: req.body?.description === null ? null : str(req.body?.description) };
    if (pick.title === undefined && pick.cover === undefined && pick.description === undefined) return reply.code(400).send({ error: "Nothing to change." });
    const manga = await ctx.series.detailsFor(id).catch(() => null);
    if (!manga) return reply.code(502).send({ error: "Couldn't read this series from its source." });
    store.setDisplay(normalizeTitle(manga.title), pick);
    mergesChanged();
    const description = await shownDescription(manga);
    return { mergedWith: mergedWith(manga.title), title: displayTitle(manga.title), description, about: parseDescription(description, manga.title) };
  });
  // A look at each listing's description (and which source it's from) for the edit sheet.
  app.get<{ Params: { id: string } }>("/api/manga/:id/merge/previews", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    const manga = await ctx.series.detailsFor(id).catch(() => null);
    if (!manga) return reply.code(502).send({ error: "Couldn't read this series from its source." });
    const items = await Promise.all(
      mergedWith(manga.title).map(async (m) => {
        const d = m.mangaId !== null ? await ctx.series.detailsFor(m.mangaId).catch(() => null) : null;
        const text = d ? parseDescription(d.description, d.title).body.replace(/\s+/g, " ").trim() : "";
        return { key: m.key, sourceName: d?.sourceName ?? null, description: text.length > 240 ? `${text.slice(0, 237).trimEnd()}…` : text, available: d !== null };
      }),
    );
    return { items };
  });
  // Label one listing with its version (Uncensored, Censored…), or clear it.
  app.put<{ Params: { id: string }; Body: { label?: unknown } }>("/api/manga/:id/version", async (req, reply) => {
    const id = Number(req.params.id);
    const label = req.body?.label;
    if (!Number.isInteger(id) || id < 0 || (label !== null && typeof label !== "string")) return reply.code(400).send({ error: "Needs a label (or null to clear it)." });
    store.setVersion(id, label as string | null);
    versionsChanged(id);
    return { version: store.versionOf(id) };
  });
  // The version to stay on for this series (merged copies included); null goes back to the automatic choice.
  app.put<{ Params: { id: string }; Body: { label?: unknown } }>("/api/manga/:id/preferred-version", async (req, reply) => {
    const id = Number(req.params.id);
    const label = req.body?.label;
    if (!Number.isInteger(id) || id < 0 || (label !== null && typeof label !== "string")) return reply.code(400).send({ error: "Needs a label (or null)." });
    const manga = await ctx.series.detailsFor(id).catch(() => null);
    if (!manga) return reply.code(502).send({ error: "Couldn't read this series from its source." });
    store.setPreferredVersion(normalizeTitle(manga.title), label as string | null);
    versionsChanged(id);
    const ids = [id, ...mergedWith(manga.title).map((m) => m.mangaId).filter((x): x is number => x !== null)];
    return { preferredVersion: preferredVersionFor(manga.title, ids) };
  });
  /** A version change can make an open "move" offer wrong: drop it and look again at the next check. */
  function versionsChanged(id: number) {
    refreshAliases();
    const title = store.knownTitle(id);
    const key = title ? normalizeTitle(title) : null;
    for (const item of store.library(true)) {
      if (item.mangaId === id || (key && normalizeTitle(item.title) === key)) {
        store.clearSwitchOffer(item.mangaId);
        store.setSetting(`autoswitch.checked.${item.mangaId}`, "1970-01-01T00:00:00.000Z");
      }
    }
  }
  app.delete<{ Params: { id: string; key: string } }>("/api/manga/:id/merge/:key", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    const manga = await titleForMerge(id);
    if (!manga) return reply.code(502).send({ error: "Couldn't read this series from its source." });
    // Taking this series' own name out of a merge is the same as taking the merge apart from this side.
    const key = req.params.key;
    const own = rawTitleKey(manga.title);
    store.unmergeTitle(store.titleAliases().has(key) ? key : own);
    mergesChanged();
    return { mergedWith: mergedWith(manga.title) };
  });
  // ---- Suggested merges: the same series listed under slightly different names --------------------
  const mbOf = (key: string) => store.bakaLink(key)?.mbId ?? null;
  /**
   * Splits Similar's results into other series and listings that look like this same series (same
   * MangaBaka entry, the same name apart from a version word, or the same tidied doujin name), which are
   * offered as a merge instead.
   */
  function splitSame(selfTitle: string, groups: SeriesGroup[]): { groups: SeriesGroup[]; sameSeries: { mangaId: number; title: string; sourceName: string; label: string | null; selfLabel: string | null }[] } {
    const selfKey = normalizeTitle(selfTitle);
    const selfMb = mbOf(selfKey);
    const self = splitVersion(selfTitle);
    const selfBase = normalizeTitle(self.base);
    const selfShown = shownKey(selfTitle);
    const dismissed = store.dismissedMerges();
    const keep: SeriesGroup[] = [];
    const same: { mangaId: number; title: string; sourceName: string; label: string | null; selfLabel: string | null }[] = [];
    for (const g of groups) {
      const hit = g.hits[0];
      const other = splitVersion(hit.title);
      const sameMb = selfMb !== null && mbOf(g.key) === selfMb;
      const sameBase = normalizeTitle(other.base) === selfBase && (other.label !== null || self.label !== null);
      // Doujin-style names that tidy to the same shown name.
      const sameShown = selfShown !== null && shownKey(hit.title) === selfShown && (looksCluttered(selfTitle) || looksCluttered(hit.title));
      if ((sameMb || sameBase || sameShown) && g.key !== selfKey && !dismissed.has(pairKey(selfKey, g.key))) {
        same.push({ mangaId: hit.mangaId, title: hit.title, sourceName: hit.sourceName, label: other.label, selfLabel: self.label });
      } else keep.push(g);
    }
    return { groups: keep, sameSeries: same };
  }
  app.get("/api/merge-suggestions", async (req) => {
    const unlocked = gate.unlocked(req.headers.cookie);
    const adultSources = new Set((await listSources(config, fetchImpl).catch(() => [])).filter((x) => x.isNsfw).map((x) => x.name));
    const isAdult = (l: { title: string; sourceName: string | null; adult: boolean }) =>
      store.adultMark(l.title) ?? (l.adult || (!!l.sourceName && adultSources.has(l.sourceName)));
    const listings = store.knownListings().filter((l) => unlocked || !isAdult(l));
    return { suggestions: suggestMerges(listings, mbOf, store.dismissedMerges()).slice(0, 100) };
  });
  app.post<{ Body: { key?: unknown; a?: unknown; b?: unknown } }>("/api/merge-suggestions/dismiss", async (req, reply) => {
    const b = req.body ?? {};
    const key = typeof b.key === "string" ? b.key : typeof b.a === "string" && typeof b.b === "string" ? pairKey(normalizeTitle(b.a), normalizeTitle(b.b)) : "";
    if (!key.includes("|")) return reply.code(400).send({ error: "Which pair?" });
    store.dismissMerge(key);
    return { ok: true };
  });

  return { refreshAliases, mergedWith, sameVersion, shownDescription, preferredVersionFor, splitSame };
}
