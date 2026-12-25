import { type ChapterInfo, displayTitle, type EngineSource, fetchChapterList, fetchMangaDetails, fetchStoredChapters, fetchStoredManga, groupKey, inScope, latestFromChapters, listSources, type MangaDetails, searchAll } from "../search.js";
import { RecentMap } from "../recent.js";
import { oneCopyEach } from "../copies.js";
import type { FastifyRequest } from "fastify";
import { parseDescription } from "../description.js";
import { type AppContext, LockedError, LATEST_TTL_MS } from "./context.js";

export interface Series {
  detailsFor: (mangaId: number, fresh?: boolean) => Promise<MangaDetails>;
  chapterCache: RecentMap<number, { at: number; value: ChapterInfo[]; }>;
  sameNumber: (mangaId: number, chapters: ChapterInfo[], number: number) => ChapterInfo | undefined;
  syncReading: (id: number, chapters: ChapterInfo[]) => void;
  knownChapters: (mangaId: number) => Promise<ChapterInfo[]>;
  chaptersFor: (mangaId: number) => Promise<ChapterInfo[]>;
  chaptersOrSaved: (mangaId: number) => Promise<ChapterInfo[]>;
}

export function seriesRoutes(ctx: AppContext): Series {
  const { app, config, store, fetchImpl, gate, scopeFor, report } = ctx;

  // `at` is when it came from the site: 0 for the engine's saved copy, which only answers what needs no site call.
  const chapterCache = new RecentMap<number, { at: number; value: ChapterInfo[] }>(400);
  // The chapter list comes from the source site, so it is slow; keep it for a few minutes.
  // A search card and the series page opened from it ask for the same list; share one request.
  const chaptersInFlight = new Map<number, Promise<ChapterInfo[]>>();
  async function chaptersFor(mangaId: number): Promise<ChapterInfo[]> {
    const cached = chapterCache.get(mangaId);
    if (cached && Date.now() - cached.at < LATEST_TTL_MS) return cached.value;
    const running = chaptersInFlight.get(mangaId);
    if (running) return running;
    const job = fetchChapterList(config, mangaId, fetchImpl).then((value) => {
      chapterCache.set(mangaId, { at: Date.now(), value });
      syncReading(mangaId, value);
      return value;
    });
    chaptersInFlight.set(mangaId, job);
    const done = () => chaptersInFlight.delete(mangaId);
    job.then(done, done);
    return job;
  }

  /** The chapter list from the source, or the engine's saved copy when the source can't be reached. */
  async function chaptersOrSaved(mangaId: number): Promise<ChapterInfo[]> {
    try {
      return await chaptersFor(mangaId);
    } catch (err) {
      const saved = await fetchStoredChapters(config, mangaId, fetchImpl).catch(() => [] as ChapterInfo[]);
      if (saved.length === 0) throw err;
      return saved;
    }
  }

  /**
   * The newest chapter list Sapphire already has, however old, else the engine's saved copy; never a site call.
   * The engine's copy only changes when Sapphire asks a site for the list, which replaces what's kept here too.
   */
  async function knownChapters(mangaId: number): Promise<ChapterInfo[]> {
    const have = chapterCache.get(mangaId);
    if (have) return have.value;
    const saved = await fetchStoredChapters(config, mangaId, fetchImpl).catch(() => [] as ChapterInfo[]);
    if (saved.length > 0 && !chapterCache.has(mangaId)) chapterCache.set(mangaId, { at: 0, value: saved });
    return chapterCache.get(mangaId)?.value ?? saved;
  }

  /**
   * Lines your reading up with a chapter list. Read chapters are kept by number as well as by id, because ids
   * don't last: another source has its own, and the engine hands out new ones when a site changes its chapter
   * addresses. Chapters whose number you've read count as read here, your place follows its chapter to the new
   * id, and moves on to the furthest one read elsewhere. Needs no source site.
   */
  function syncReading(id: number, chapters: ChapterInfo[]): void {
    if (chapters.length > 0) store.transaction(() => applySync(id, chapters));
  }
  function applySync(id: number, chapters: ChapterInfo[]): void {
    const doneHere = new Set(store.readChapterIds(id));
    store.recordReadNumbers(id, chapters.filter((c) => doneHere.has(c.id)).map((c) => c.chapterNumber), true);
    const carried = store.applyReadFromOtherSources(id, chapters);
    const p = store.getProgress(id);
    if (p && !chapters.some((c) => c.id === p.chapterId)) {
      const now = sameNumber(id, chapters, p.chapterNumber);
      if (now) store.moveProgressTo(id, now.id);
    }
    if (carried.length === 0 || !store.inLibrary(id)) return;
    const furthest = carried.reduce((a, b) => (b.chapterNumber > a.chapterNumber ? b : a));
    if (!p || furthest.chapterNumber > p.chapterNumber) {
      store.saveProgress(id, { chapterId: furthest.id, chapterNumber: furthest.chapterNumber, chapterName: furthest.name, pageIndex: 0, pageOffset: 0, finished: true });
    }
  }
  /** The chapter with this number, in the copy shown for the series. */
  const sameNumber = (mangaId: number, chapters: ChapterInfo[], number: number) =>
    number < 0 ? undefined : oneCopyEach(chapters, store.getSetting(`chapter_copies.${mangaId}`)).find((c) => c.chapterNumber === number);

  // Series details come from the source site too (and the reader asks for them on every chapter),
  // so keep them for a while. The library check and an explicit refresh bypass this.
  const detailsCache = new Map<number, { at: number; value: Promise<MangaDetails> }>();
  function detailsFor(mangaId: number, fresh = false): Promise<MangaDetails> {
    const cached = detailsCache.get(mangaId);
    if (!fresh && cached && Date.now() - cached.at < 30 * 60 * 1000) return cached.value;
    const full = fetchMangaDetails(config, mangaId, fetchImpl);
    if (fresh) {
      detailsCache.set(mangaId, { at: Date.now(), value: full });
      full.catch(() => detailsCache.delete(mangaId));
      return full;
    }
    // Details hardly change, so what the engine saved last time answers at once (when it has been filled in
    // before); the refresh from the source runs behind it and replaces it when done (Dan, Nov 24: slow page).
    const value = fetchStoredManga(config, mangaId, fetchImpl).then(
      (s) => (s.initialized ? s.details : full),
      () => full,
    );
    detailsCache.set(mangaId, { at: Date.now(), value });
    full.then(
      (v) => detailsCache.set(mangaId, { at: Date.now(), value: Promise.resolve(v) }),
      () => undefined,
    );
    value.catch(() => detailsCache.delete(mangaId));
    return value;
  }
  // Which copy of a chapter listed twice (official / fan translation) a series shows: a group, "all", or null (official first).
  app.put<{ Params: { id: string }; Body: { pref?: unknown } }>("/api/manga/:id/chapter-copies", async (req, reply) => {
    const id = Number(req.params.id);
    const pref = req.body?.pref;
    if (!Number.isInteger(id) || id < 0 || (pref !== null && (typeof pref !== "string" || pref.length > 100))) return reply.code(400).send({ error: "pref is a group name, all, or null." });
    if (pref === null) store.deleteSetting(`chapter_copies.${id}`);
    else store.setSetting(`chapter_copies.${id}`, pref.trim().toLowerCase());
    return { ok: true, pref };
  });

  // The same series on other sources, so you can see when another site is further ahead.
  app.get<{ Params: { id: string } }>("/api/manga/:id/alternatives", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    try {
      // The saved details do: this is asked most when the series' own source is down.
      const manga = await detailsFor(id);
      // Merged series are listed under other names too, so look each one up.
      const names = [...new Set([manga.title, ...ctx.merges.mergedWith(manga.title).map((m) => m.title)])].slice(0, 4);
      const found = await Promise.all(names.map((n) => searchAll(config, n, { fetchImpl, onResult: report, scope: scopeFor(req) }).catch(() => null)));
      const key = groupKey(manga.title);
      const searched = found.flatMap((f) => f?.groups.find((g) => g.key === key)?.hits ?? []);
      // Remember everything found together (this listing too), so opening any of them lists the rest,
      // even when one site's own search can't find the others by their name.
      store.rememberListings(key, [
        { mangaId: id, title: manga.title, sourceId: manga.sourceId, sourceName: manga.sourceName ?? "Source" },
        ...searched.map((h) => ({ mangaId: h.mangaId, title: h.title, sourceId: h.sourceId, sourceName: h.sourceName })),
      ]);
      const sources = await listSources(config, fetchImpl).catch(() => [] as EngineSource[]);
      const allowed = new Set(sources.filter((x) => inScope(x, scopeFor(req))).map((x) => x.id));
      const remembered = store
        .seenListings([key])
        // Still the same series (a merge may have been undone), and a source you can see right now.
        .filter((l) => groupKey(l.title) === key && allowed.has(l.sourceId))
        .map((l) => ({ mangaId: l.mangaId, sourceId: l.sourceId, sourceName: l.sourceName, title: l.title, thumbnailUrl: null }));
      const hits = [...searched, ...remembered]
        .filter((h, i, all) => all.findIndex((x) => x.mangaId === h.mangaId) === i)
        .filter((h) => h.mangaId !== id && h.sourceId !== manga.sourceId)
        .slice(0, 8);
      const alternatives = await Promise.all(
        hits.map(async (h) => {
          try {
            // One source that hangs doesn't hold up the others.
            const latest = latestFromChapters(await Promise.race([chaptersFor(h.mangaId), new Promise<never>((_, no) => setTimeout(() => no(new Error("too slow")), 20_000).unref())]));
            return { mangaId: h.mangaId, sourceName: h.sourceName, version: store.versionOf(h.mangaId), ...latest };
          } catch {
            return null;
          }
        }),
      );
      return {
        alternatives: alternatives
          .filter((a): a is NonNullable<typeof a> => a !== null)
          .sort((a, b) => (b.latestNumber ?? -1) - (a.latestNumber ?? -1))
          // A site can list the same title twice (two entries); show each site once per version, furthest ahead.
          .filter((a, i, all) => all.findIndex((x) => x.sourceName === a.sourceName && ctx.merges.sameVersion(x.version, a.version)) === i),
      };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Couldn't look for other sources." });
    }
  });

  /** A short, readable reason from an engine error (no stack trace), shown beside "couldn't load". */
  const reasonOf = (err: unknown): string => {
    const m = err instanceof Error ? err.message : String(err);
    const cut = m.search(/\s(?:at\s|java\.|kotlin|Caused by)/);
    // The engine calls every 403 from a site behind Cloudflare a failed bypass, also when the site itself said no
    // (an outdated extension, its own captcha), so this doesn't blame Cloudflare.
    if (/cloudflarebypass/i.test(m)) return "The site refused the request. It may want a puzzle solved, or its extension may need an update on the Sources page.";
    return (cut > 0 ? m.slice(0, cut) : m).replace(/^Exception while fetching data \([^)]*\)\s*:\s*/, "").trim().slice(0, 200);
  };

  app.get<{ Params: { id: string } }>("/api/manga/:id/latest", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    try {
      return latestFromChapters(await chaptersFor(id));
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Couldn't load chapters from the source.", detail: reasonOf(err) });
    }
  });

  /**
   * Everything the series page shows. `live` is false for the quick answer from what the engine saved last
   * time (no source site involved), which skips the bookkeeping the live answer does.
   */
  async function seriesPayload(req: FastifyRequest, id: number, manga: MangaDetails, chapters: ChapterInfo[], live: boolean) {
    const description = await ctx.merges.shownDescription(manga).catch(() => manga.description);
    const adultSource = await ctx.sources.adultSourceOf(manga.sourceId);
    const mark = store.adultMark(manga.title);
    const adult = mark ?? adultSource;
    // A series not seen before is judged here, once its source is known: 18+ while locked isn't shown.
    if (adult && !gate.unlocked(req.headers.cookie)) throw new LockedError();
    if (live) {
      if (store.inLibrary(id)) {
        store.setChapterNumbers(id, chapters.map((c) => c.chapterNumber));
        store.setGenres(id, manga.genre);
      }
      store.recordSeriesMeta(id, manga.title, manga.sourceName, adult);
      // After the title is known: reading is matched by it.
      syncReading(id, chapters);
      // Whatever got marked read some other way (another source, a missed save), its saved copy can go.
      if (store.inLibrary(id)) ctx.checks.autoDeleteFor(id);
    } else syncReading(id, chapters);
    return {
      // Shown under a merged series' primary name; the source's own name stays in sourceTitle.
      manga: { ...manga, title: displayTitle(manga.title), description },
      sourceTitle: manga.title,
      about: parseDescription(description, manga.title),
      adult,
      adultSource,
      markedAdult: mark === true,
      markedSafe: mark === false,
      mergedWith: ctx.merges.mergedWith(manga.title),
      version: store.versionOf(id),
      preferredVersion: ctx.merges.preferredVersionFor(manga.title, [id, ...ctx.merges.mergedWith(manga.title).map((m) => m.mangaId).filter((x): x is number => x !== null)]),
      reader: ctx.library.readerPrefs(id, manga.sourceId, ctx.library.deviceOf(req)),
      liked: store.isLiked(id),
      chapters,
      latest: latestFromChapters(chapters),
      inLibrary: store.inLibrary(id),
      progress: store.getProgress(id),
      readChapterIds: store.readChapterIds(id),
      categories: store.seriesCategories(id),
      primaryTags: ctx.taste.primaryTagsOf(manga.title),
      copyPref: store.getSetting(`chapter_copies.${id}`),
      ...(live ? {} : { saved: true }),
    };
  }

  app.get<{ Params: { id: string } }>("/api/manga/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    try {
      const [manga, chapters] = await Promise.all([detailsFor(id), chaptersFor(id)]);
      return await seriesPayload(req, id, manga, chapters, true);
    } catch (err) {
      if (err instanceof LockedError) return reply.code(403).send({ error: "18+ mode is locked." });
      req.log.error(err);
      return reply.code(502).send({ error: "Couldn't load this series from the source.", detail: reasonOf(err) });
    }
  });

  /**
   * The quick first answer for the series page: what the engine saved last time, without the source site.
   * The page shows it at once and swaps in the live answer when that arrives. A fresh chapter list already
   * fetched in the last few minutes is used instead of the saved one.
   */
  app.get<{ Params: { id: string } }>("/api/manga/:id/saved", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    try {
      const cachedDetails = detailsCache.get(id);
      const [stored, chapters] = await Promise.all([
        fetchStoredManga(config, id, fetchImpl),
        chapterCache.get(id) && Date.now() - chapterCache.get(id)!.at < LATEST_TTL_MS ? chapterCache.get(id)!.value : fetchStoredChapters(config, id, fetchImpl).catch(() => [] as ChapterInfo[]),
      ]);
      // A resolved live answer in memory beats the engine's copy.
      const settled = cachedDetails ? await Promise.race([cachedDetails.value, new Promise<null>((r) => setTimeout(() => r(null), 0))]).catch(() => null) : null;
      return await seriesPayload(req, id, settled ?? stored.details, chapters, false);
    } catch (err) {
      if (err instanceof LockedError) return reply.code(403).send({ error: "18+ mode is locked." });
      req.log.warn(err, "no saved copy of this series");
      return reply.code(404).send({ error: "Nothing saved for this series yet." });
    }
  });

  // Mark chapters read or unread by hand (e.g. ones read elsewhere). Marking ahead of where you are
  // moves your place to the furthest chapter marked, so unread counts and alerts follow.
  app.post<{ Params: { id: string }; Body: { chapterIds?: unknown; read?: unknown } }>("/api/manga/:id/read", async (req, reply) => {
    const id = Number(req.params.id);
    const { chapterIds, read } = req.body ?? {};
    if (!Number.isInteger(id) || !Array.isArray(chapterIds) || !chapterIds.every(Number.isInteger) || typeof read !== "boolean") {
      return reply.code(400).send({ error: "Send chapterIds and read." });
    }
    try {
      // Marking needs no source site: the saved list will do when it can't be reached.
      const chapters = await chaptersOrSaved(id);
      const picked = chapters.filter((c) => (chapterIds as number[]).includes(c.id));
      // Unread goes for every copy of the chapter, or the other copy's mark would bring it back.
      const numbers = new Set(picked.map((c) => c.chapterNumber).filter((n) => n >= 0));
      const marked = read ? picked : chapters.filter((c) => picked.includes(c) || numbers.has(c.chapterNumber));
      store.transaction(() => {
        store.setChaptersRead(id, marked.map((c) => c.id), read);
        store.recordReadNumbers(id, marked.map((c) => c.chapterNumber), read);
      });
      if (read && marked.length > 0) {
        const furthest = marked.reduce((a, b) => (b.chapterNumber > a.chapterNumber ? b : a));
        const p = store.getProgress(id);
        if (!p || furthest.chapterNumber > p.chapterNumber) {
          store.saveProgress(id, { chapterId: furthest.id, chapterNumber: furthest.chapterNumber, chapterName: furthest.name, pageIndex: 0, pageOffset: 0, finished: true });
        }
      }
      // Marking by hand counts like finishing in the reader: read downloads go, the next ones come.
      if (read && marked.length > 0 && store.inLibrary(id)) {
        ctx.checks.autoDeleteFor(id);
        void ctx.checks.autoDownloadFor(id).catch(() => 0);
      }
      if (!read && marked.length > 0) {
        // Unmarking at or before your place moves your place back to just before the earliest one.
        const earliest = Math.min(...marked.map((c) => c.chapterNumber));
        const p = store.getProgress(id);
        if (p && earliest <= p.chapterNumber) {
          const before = chapters.filter((c) => c.chapterNumber >= 0 && c.chapterNumber < earliest).sort((a, b) => b.chapterNumber - a.chapterNumber)[0];
          if (before) store.saveProgress(id, { chapterId: before.id, chapterNumber: before.chapterNumber, chapterName: before.name, pageIndex: 0, pageOffset: 0, finished: false });
          else store.clearProgress(id);
        }
      }
      return { readChapterIds: store.readChapterIds(id), progress: store.getProgress(id) };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Couldn't load this series' chapters." });
    }
  });

  return { detailsFor, chapterCache, sameNumber, syncReading, knownChapters, chaptersFor, chaptersOrSaved };
}
