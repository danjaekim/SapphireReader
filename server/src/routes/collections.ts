import { creatorKeys, creatorsIn, type Found, nextSlot, relatedTo, type Slot, slotsOf } from "../collections.js";
import { parseDescription } from "../description.js";
import { withKnownBy } from "../knownby.js";
import { listSources, normalizeTitle, type Scope, searchAll, type SearchResult, type SourceHit } from "../search.js";
import type { CollectionItem } from "../store.js";
import { tidyTitle } from "../titles.js";
import type { AppContext } from "./context.js";

export interface Collections {
  /** A search across your sources, shared by everything a series page looks up at the same time. */
  searchFor: (query: string, scope: Scope) => Promise<SearchResult>;
  /** Every listing in the same collection as this one (itself included); empty when it isn't in one. */
  idsWith: (mangaId: number) => Set<number>;
}

const DAY = 24 * 60 * 60 * 1000;
/** New parts are looked for this often; sooner when a source didn't answer. */
const RECHECK_MS = 7 * DAY;
const RETRY_MS = 6 * 60 * 60 * 1000;
const SEARCH_KEEP_MS = 10 * 60 * 1000;

/** Doujin collections (18+ only for now, Dan Dec 26): finding, showing and editing them. See docs/PROJECT.md §5.11. */
export function collectionsRoutes(ctx: AppContext): Collections {
  const { app, config, store, fetchImpl, gate, report } = ctx;

  const searches = new Map<string, { at: number; value: Promise<SearchResult> }>();
  function searchFor(query: string, scope: Scope): Promise<SearchResult> {
    const key = `${scope}|${query.trim().toLowerCase()}`;
    for (const [k, v] of searches) if (Date.now() - v.at > SEARCH_KEEP_MS) searches.delete(k);
    const have = searches.get(key);
    if (have) return have.value;
    const value = searchAll(config, query, { fetchImpl, scope, onResult: report }).then((r) => withKnownBy(config, r, query, { fetchImpl, scope }));
    searches.set(key, { at: Date.now(), value });
    // When nothing answered, the next look asks again.
    value.then((r) => r.failed.length >= r.searched && searches.delete(key), () => searches.delete(key));
    return value;
  }

  /** What identifies a series' makers, whether it's a doujin at all, and the entry itself. */
  async function subject(id: number) {
    const manga = await ctx.series.detailsFor(id);
    const facets = parseDescription(manga.description, manga.title).facets;
    const facet = (label: string) => facets.find((f) => f.label === label)?.values ?? [];
    const front = creatorsIn(manga.title).front;
    const adult = await ctx.sources.adultFor(manga.sourceId, manga.title);
    const creators = [...facet("Artists"), ...facet("Groups"), ...front, manga.artist, manga.author].filter((n): n is string => !!n?.trim());
    const doujin =
      adult &&
      (front.length > 0 || facet("Artists").length > 0 || facet("Groups").length > 0 || manga.genre.some((g) => /doujin/i.test(g)) || (await ctx.series.knownChapters(id)).length === 1);
    return { manga, adult, doujin, creators };
  }
  const entryOf = (h: { mangaId: number; title: string; sourceId: string; sourceName: string }) => ({ mangaId: h.mangaId, title: h.title, sourceId: h.sourceId, sourceName: h.sourceName });

  /** Names worth searching: one spelling each, the ones naming one person or circle, at most two. */
  function queriesFor(creators: string[]): string[] {
    const out = new Map<string, string>();
    for (const c of creators.flatMap((n) => n.split(/\s*[,、，]\s*/))) for (const k of creatorKeys([c])) if (!out.has(k)) out.set(k, c.trim());
    return [...out.values()].slice(0, 2);
  }
  /** 18+ listings from these searches, one row per listing. */
  async function hitsFor(queries: string[], own: string, name?: string): Promise<{ hits: SourceHit[]; complete: boolean; answered: boolean }> {
    const adult = (await listSources(config, fetchImpl)).filter((s) => s.isNsfw);
    const adultSources = new Set(adult.map((s) => s.id));
    const adultNames = new Set(adult.map((s) => s.name));
    // The makers' names go to every source, as "Same group" does, so the two share one search. The work's own name
    // only goes to 18+ ones, unless it's listed elsewhere.
    const results = await Promise.all([
      ...queries.map((q) => searchFor(q, "all").catch(() => null)),
      ...(name ? [searchFor(name, own && !adultSources.has(own) ? "all" : "adult").catch(() => null)] : []),
    ]);
    const seen = new Map<number, SourceHit>();
    for (const r of results) {
      for (const h of r?.groups.flatMap((g) => g.hits) ?? []) {
        const mark = store.adultMark(h.title);
        if (!seen.has(h.mangaId) && (mark ?? (adultSources.has(h.sourceId) || h.sourceId === own))) seen.set(h.mangaId, h);
      }
    }
    return {
      hits: [...seen.values()],
      complete: results.every((r) => r !== null && !r.failed.some((f) => adultNames.has(f.sourceName))),
      answered: results.some((r) => r !== null && r.searched > r.failed.length),
    };
  }

  const running = new Map<number, Promise<void>>();
  /** Looks for related entries of a listing and saves what it finds; one look at a time per listing. */
  function detect(id: number): Promise<void> {
    const have = running.get(id);
    if (have) return have;
    const job = detectNow(id).finally(() => running.delete(id));
    running.set(id, job);
    return job;
  }
  async function detectNow(id: number): Promise<void> {
    const { manga, doujin, creators } = await subject(id);
    if (!doujin) return store.setCollectionCheck([id], Date.now() + RECHECK_MS);
    const self = { mangaId: id, title: manga.title, sourceId: manga.sourceId, sourceName: manga.sourceName ?? "Source" };
    const keys = creatorKeys(creators);
    // The makers' other works first; its own name too, for what those lists cut off.
    const alone = relatedTo(self, [], keys);
    const { hits, complete, answered } = await hitsFor(queriesFor(creators), manga.sourceId, alone.name);
    if (!answered) return;
    const { name, found } = relatedTo(self, hits.map(entryOf), keys);
    const ids = save(id, name, queriesFor(creators), found);
    store.setCollectionCheck([...ids, id], Date.now() + (complete ? RECHECK_MS : RETRY_MS));
  }

  /** Joins what was found with what's saved; your own arrangement always wins. Returns the listings it covers. */
  function save(id: number, name: string, creators: string[], found: Found<Omit<CollectionItem, "label" | "pos">>[]): number[] {
    const fresh: CollectionItem[] = found.map((f) => ({ ...f.entry, label: f.label, pos: null }));
    return store.transaction(() => {
      // Its own collection, else one that already has an entry it belongs with (unless you took it out of there).
      const near = [id, ...fresh.map((f) => f.mangaId)];
      const mineId = store.collectionOf(id);
      const candidates = [...new Set(near.map((m) => store.collectionOf(m)).filter((c): c is number => c !== null))]
        .map((c) => store.collection(c)!)
        .filter((c) => !c.out.some((o) => o.mangaId === id));
      const target = candidates.find((c) => c.id === mineId) ?? candidates.find((c) => c.edited) ?? candidates[0] ?? null;
      const out = new Set(target?.out.map((o) => o.mangaId));
      const taken = (m: number) => {
        const c = store.collectionOf(m);
        if (c === null || c === target?.id) return false;
        const other = store.collection(c)!;
        // One you arranged keeps its entries, and one you took this listing out of stays apart from it.
        return other.edited || other.out.some((o) => o.mangaId === id);
      };
      const have = new Set(target?.items.map((i) => i.mangaId));
      const added = fresh.filter((f) => !have.has(f.mangaId) && !out.has(f.mangaId) && !taken(f.mangaId));
      // An automatic one follows the newest reading of the names; one you edited only gains entries.
      const byId = new Map(fresh.map((f) => [f.mangaId, f]));
      const kept = (target?.items ?? []).map((i) => (target!.edited ? i : { ...i, label: byId.get(i.mangaId)?.label ?? i.label }));
      const items = [...kept, ...added];
      if (!target && slotsOf(items, normalizeTitle).length < 2) return [id];
      if (target && added.length === 0 && target.edited) return items.map((i) => i.mangaId);
      store.saveCollection({ id: target?.id ?? null, name: target?.name ?? name, creators: target?.creators.length ? target.creators : creators, edited: target?.edited ?? false, items, out: target?.out ?? [] });
      return items.map((i) => i.mangaId);
    });
  }

  /** Whether every chapter Sapphire knows of a listing is read. */
  async function isRead(item: CollectionItem): Promise<boolean> {
    const ids = new Set(store.readChapterIds(item.mangaId));
    if (ids.size === 0 && !store.titleRead(item.title)) return false;
    const chapters = await ctx.series.knownChapters(item.mangaId);
    const numbers = store.readNumbersOf(item.mangaId);
    // Read on another listing of the same name, this one never opened.
    if (chapters.length === 0 || ids.size + numbers.size === 0) return true;
    return chapters.every((c) => ids.has(c.id) || numbers.has(c.chapterNumber));
  }
  /** The upload to open for a spot: the one you're on, one you've started, an uncensored one, else the first. */
  function openIn(slot: Slot<CollectionItem>, here: number | null): CollectionItem {
    const uncensored = (i: CollectionItem) => /\b(?:un|de)censored\b/i.test(`${i.title} ${store.versionOf(i.mangaId) ?? ""}`);
    return slot.items.find((i) => i.mangaId === here) ?? slot.items.find((i) => store.getProgress(i.mangaId) !== null) ?? slot.items.find(uncensored) ?? slot.items[0];
  }

  async function answer(cid: number, here: number | null) {
    const c = store.collection(cid);
    if (!c) return null;
    const slots = slotsOf(c.items, normalizeTitle);
    const read = await Promise.all(slots.map(async (s) => (await Promise.all(s.items.map(isRead))).some(Boolean)));
    // Parts in a compilation you've read count as read.
    const covered = slots.filter((s, i) => read[i] && s.place.kind === "comp" && s.place.from !== null).map((s) => s.place);
    const done = (s: Slot, i: number) => read[i] || (s.place.kind === "part" && covered.some((p) => s.place.from! >= p.from! && s.place.from! <= p.to!));
    const current = here === null ? undefined : slots.find((s) => s.items.some((i) => i.mangaId === here));
    const next = current ? nextSlot(slots, current) : null;
    const entry = (s: Slot<CollectionItem>, i: number) => {
      const open = openIn(s, here);
      return { mangaId: open.mangaId, ids: s.items.map((x) => x.mangaId), title: open.title, sourceName: open.sourceName, label: s.label, kind: s.place.kind, copies: s.items.length, read: done(s, i) };
    };
    const entries = slots.map(entry);
    return {
      id: c.id,
      name: c.name,
      by: c.creators,
      edited: c.edited,
      entries,
      current: current ? slots.indexOf(current) : null,
      next: next ? slots.indexOf(next) : null,
      removed: c.out.map((o) => ({ mangaId: o.mangaId, title: o.title, sourceName: o.sourceName, label: o.label })),
    };
  }

  const locked = (req: { headers: { cookie?: string } }) => !gate.unlocked(req.headers.cookie);
  const idFrom = (v: string) => (/^\d+$/.test(v) ? Number(v) : null);

  /** The strip on the series page. Saved ones answer at once and look for new parts behind it; `null` when there are none. */
  app.get<{ Params: { id: string } }>("/api/manga/:id/collection", async (req, reply) => {
    const id = idFrom(req.params.id);
    if (id === null) return reply.code(400).send({ error: "Bad id." });
    if (locked(req)) return { collection: null };
    const have = store.collectionOf(id);
    if (store.collectionCheckDue(id)) {
      const look = detect(id).catch((err) => req.log.warn(err, "couldn't look for related entries"));
      if (have === null) await look;
    }
    const cid = store.collectionOf(id);
    const collection = cid === null ? null : await answer(cid, id);
    return { collection: collection && collection.entries.length > 1 ? collection : null };
  });

  /** Starts a collection by hand from a series that has none (or returns the one it's in). */
  app.post<{ Params: { id: string } }>("/api/manga/:id/collection", async (req, reply) => {
    const id = idFrom(req.params.id);
    if (id === null) return reply.code(400).send({ error: "Bad id." });
    if (locked(req)) return reply.code(403).send({ error: "18+ mode is locked." });
    const have = store.collectionOf(id);
    if (have !== null) return { id: have };
    try {
      const { manga, adult, creators } = await subject(id);
      if (!adult) return reply.code(400).send({ error: "Collections are only for 18+ series for now." });
      const self = { mangaId: id, title: manga.title, sourceId: manga.sourceId, sourceName: manga.sourceName ?? "Source" };
      const { name, found } = relatedTo(self, [], creatorKeys(creators));
      return { id: store.saveCollection({ id: null, name, creators: queriesFor(creators), edited: true, items: [{ ...self, label: found[0].label, pos: 0 }], out: [] }) };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Couldn't read this series from its source." });
    }
  });

  app.register(async (part) => {
    part.addHook("onRequest", async (req, reply) => {
      if (locked(req)) return reply.code(403).send({ error: "18+ mode is locked." });
    });
    const find = (v: string) => {
      const cid = idFrom(v);
      return cid === null ? null : store.collection(cid);
    };

    part.get<{ Params: { cid: string } }>("/api/collections/:cid", async (req, reply) => {
      const c = find(req.params.cid);
      const collection = c && (await answer(c.id, null));
      return collection ? { collection } : reply.code(404).send({ error: "That collection is gone." });
    });

    /** Saves the edit page: the name, every entry in order (one with several listings keeps them together), and what's left out. */
    part.put<{ Params: { cid: string }; Body: { name?: unknown; entries?: unknown; removed?: unknown } }>("/api/collections/:cid", async (req, reply) => {
      const c = find(req.params.cid);
      if (!c) return reply.code(404).send({ error: "That collection is gone." });
      const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 200) : "";
      type Sent = { ids: number[]; label: string; title?: string; sourceId?: string; sourceName?: string };
      const good = (e: unknown): e is Sent => {
        const x = e as Sent | null;
        return !!x && Array.isArray(x.ids) && x.ids.length > 0 && x.ids.every((i) => Number.isInteger(i) && i >= 0) && typeof x.label === "string";
      };
      const entries = Array.isArray(req.body?.entries) ? (req.body!.entries as unknown[]) : [];
      const removed = Array.isArray(req.body?.removed) ? (req.body!.removed as unknown[]).filter((i): i is number => Number.isInteger(i)) : [];
      if (!name || entries.length === 0 || entries.length > 300 || !entries.every(good)) return reply.code(400).send({ error: "Needs a name and at least one entry." });
      const known = new Map([...c.items, ...c.out].map((i) => [i.mangaId, i]));
      const items: CollectionItem[] = [];
      for (const [pos, e] of (entries as Sent[]).entries()) {
        for (const mangaId of e.ids) {
          if (items.some((i) => i.mangaId === mangaId)) continue;
          const old = known.get(mangaId);
          const title = old?.title ?? (typeof e.title === "string" ? e.title.slice(0, 500) : "");
          if (!title) return reply.code(400).send({ error: "An added entry needs its name." });
          items.push({ mangaId, title, sourceId: old?.sourceId ?? String(e.sourceId ?? ""), sourceName: old?.sourceName ?? String(e.sourceName ?? "Source"), label: e.label.trim().slice(0, 40) || "1", pos });
        }
      }
      const left = new Set(items.map((i) => i.mangaId));
      // Anything that turned up while you were editing isn't in the list sent: it stays, unplaced.
      const sent = new Set([...left, ...removed]);
      const late = c.items.filter((i) => !sent.has(i.mangaId)).map((i) => ({ ...i, pos: null }));
      const out = [...known.values()].filter((i) => !left.has(i.mangaId) && removed.includes(i.mangaId));
      store.saveCollection({ id: c.id, name, creators: c.creators, edited: true, items: [...items, ...late], out });
      return { collection: await answer(c.id, null) };
    });

    /** Forgets your changes and works it out again from the names. */
    part.post<{ Params: { cid: string } }>("/api/collections/:cid/reset", async (req, reply) => {
      const c = find(req.params.cid);
      if (!c) return reply.code(404).send({ error: "That collection is gone." });
      const seed = [...c.items].sort((a, b) => (a.pos ?? Infinity) - (b.pos ?? Infinity))[0];
      store.deleteCollection(c.id);
      try {
        store.setCollectionCheck([seed.mangaId], 0);
        await detect(seed.mangaId);
        // No source answered: nothing was learned, so keep what you had.
        if (store.collectionCheckDue(seed.mangaId)) throw new Error("no source answered");
      } catch (err) {
        req.log.warn(err, "couldn't look for related entries");
        if (store.collectionOf(seed.mangaId) === null) store.saveCollection(c);
        return reply.code(502).send({ error: "Your sources aren't answering. Nothing was changed." });
      }
      const cid = store.collectionOf(seed.mangaId);
      return { collection: cid === null ? null : await answer(cid, null), mangaId: seed.mangaId };
    });

    /** Other works by the same people, to add by hand. */
    part.get<{ Params: { cid: string } }>("/api/collections/:cid/more", async (req, reply) => {
      const c = find(req.params.cid);
      if (!c) return reply.code(404).send({ error: "That collection is gone." });
      const inIt = new Set(c.items.map((i) => i.mangaId));
      const { hits, answered } = c.creators.length > 0 ? await hitsFor(c.creators, "").catch(() => ({ hits: [] as SourceHit[], answered: false })) : { hits: [] as SourceHit[], answered: true };
      const seen = new Set<string>();
      const more = hits.filter((h) => {
        const key = normalizeTitle(h.title);
        return !inIt.has(h.mangaId) && !seen.has(key) && !!seen.add(key);
      });
      return { by: c.creators, answered, items: more.slice(0, 40).map((h) => ({ ...entryOf(h), shown: tidyTitle(h.title) })) };
    });
  });

  const idsWith = (mangaId: number) => {
    const cid = store.collectionOf(mangaId);
    return new Set(cid === null ? [] : store.collection(cid)!.items.map((i) => i.mangaId));
  };
  return { searchFor, idsWith };
}
