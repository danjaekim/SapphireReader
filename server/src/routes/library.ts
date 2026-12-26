import { oneCopyEach } from "../copies.js";
import { fetchMangaDetails, fetchPageCounts, fetchStoredChapters, normalizeTitle } from "../search.js";
import { registerLibraryBulk } from "../librarybulk.js";
import type { LibraryItem, ProgressInput } from "../store.js";
import { type AppContext, shown } from "./context.js";

// How a series is read: scrolling (webtoons) or one page at a time, left-to-right or right-to-left.
// Each series can have its own; otherwise the default (which the person can also set) applies.
export type ReaderPrefs = { mode: "scroll" | "paged"; direction: "ltr" | "rtl" };

// Per level: the series, then its source (one site is all manga, another all webtoons), then the
// default. At each level this device's choice wins over the shared one.
export type PrefsLevel = "series" | "source" | "default";

export interface Library {
  readerPrefs: (mangaId: number, sourceId?: string | null, device?: string | null) => ReaderPrefs & { custom: boolean; level: PrefsLevel };
  deviceOf: (req: { headers: Record<string, string | string[] | undefined> }) => string | null;
}

export function libraryRoutes(ctx: AppContext): Library {
  const { app, config, store, fetchImpl, notify, gate, downloader } = ctx;

  /**
   * Where an update's Open goes: the first chapter after the furthest you've read, from the engine's saved
   * chapter list (no site call). Null when that list isn't saved yet; the page then opens the series.
   */
  async function nextUnreadId(mangaId: number, title: string): Promise<number | null> {
    const chapters = oneCopyEach(await ctx.series.knownChapters(mangaId), store.getSetting(`chapter_copies.${mangaId}`));
    const read = new Set(store.readChapterIds(mangaId));
    const done = store.furthestRead(normalizeTitle(title)) ?? -Infinity;
    const next = chapters
      .filter((c) => c.chapterNumber >= 0 && c.chapterNumber > done && !read.has(c.id))
      .sort((a, b) => a.chapterNumber - b.chapterNumber)[0];
    return next?.id ?? null;
  }
  async function withOpen<T extends { mangaId: number; title: string }>(rows: T[]): Promise<(T & { openChapterId: number | null })[]> {
    return Promise.all(rows.map(async (r) => ({ ...r, openChapterId: await nextUnreadId(r.mangaId, r.title) })));
  }
  // Where "Continue reading" goes: the chapter you're partway through, else the next one you haven't read.
  app.get<{ Params: { id: string } }>("/api/manga/:id/open", async (req, reply) => {
    const id = Number(req.params.id);
    const item = store.library(true).find((i) => i.mangaId === id);
    if (!item) return reply.code(404).send({ error: "That series isn't in your library." });
    return { chapterId: item.openChapterId ?? (await nextUnreadId(id, item.title)) };
  });
  app.get("/api/updates", async (req) => ({
    items: shown(await withOpen(store.updateFeed({ includeAdult: gate.unlocked(req.headers.cookie) }))),
    lastCheckedAt: store.lastChecked(),
  }));

  // The number on the Updates tab: the same rows, without working out what each one opens.
  app.get("/api/updates/count", async (req) => ({ count: store.updateFeed({ includeAdult: gate.unlocked(req.headers.cookie) }).length }));

  /** Places saved before page counts were kept: the engine remembers how many pages a chapter you've opened has. */
  async function withPageCounts(items: LibraryItem[]): Promise<LibraryItem[]> {
    const missing = items.filter((i) => i.pages && !i.pages.read && i.pages.of === null).map((i) => i.progress!.chapterId);
    if (missing.length === 0) return items;
    const counts = await fetchPageCounts(config, missing, fetchImpl).catch(() => new Map<number, number>());
    for (const [id, n] of counts) store.setPlacePages(id, n);
    return items.map((i) => (i.pages && counts.has(i.progress!.chapterId) ? { ...i, pages: { ...i.pages, of: counts.get(i.progress!.chapterId)! } } : i));
  }

  // Everything the home page needs that comes from Sapphire's own database (recommendations load separately).
  app.get("/api/home", async (req) => {
    const unlocked = gate.unlocked(req.headers.cookie);
    const library = shown(store.library(unlocked));
    const continueReading = library
      .filter((i) => i.progress && (i.unread ?? 0) > 0)
      .sort((a, b) => b.progress!.updatedAt.localeCompare(a.progress!.updatedAt))
      .slice(0, 12);
    return {
      libraryCount: library.length,
      continueReading: await Promise.all((await withPageCounts(continueReading)).map(async (i) => ({ ...i, openChapterId: i.openChapterId ?? (await nextUnreadId(i.mangaId, i.title)) }))),
      // Updates you've since read (on any source) are done with, so they don't sit on the home page.
      newChapters: shown(await withOpen(store.updateFeed({ includeAdult: unlocked, caughtUpOnly: true, limit: 8 }))),
      lastCheckedAt: store.lastChecked(),
      alertsOn: notify !== null,
    };
  });

  app.get("/api/likes", async (req) => ({ items: shown(store.likes(gate.unlocked(req.headers.cookie))) }));
  app.get("/api/history", async (req) => ({ items: shown(store.history(gate.unlocked(req.headers.cookie))) }));
  app.delete<{ Params: { id: string } }>("/api/history/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: "Bad id." });
    store.removeHistory(id);
    return { ok: true };
  });

  // Library categories (shelves such as Reading, Plan to read, Dropped).
  const categoryName = (v: unknown) => (typeof v === "string" && v.trim().length > 0 && v.trim().length <= 40 ? v.trim() : null);
  app.get("/api/categories", async (req) => ({ categories: store.categories(gate.unlocked(req.headers.cookie)) }));
  app.post<{ Body: { name?: unknown } }>("/api/categories", async (req, reply) => {
    const name = categoryName(req.body?.name);
    if (!name) return reply.code(400).send({ error: "A name of 1 to 40 characters." });
    return { id: store.createCategory(name), categories: store.categories(gate.unlocked(req.headers.cookie)) };
  });
  app.patch<{ Params: { id: string }; Body: { name?: unknown } }>("/api/categories/:id", async (req, reply) => {
    const name = categoryName(req.body?.name);
    if (!name) return reply.code(400).send({ error: "A name of 1 to 40 characters." });
    store.renameCategory(Number(req.params.id), name);
    return { categories: store.categories(gate.unlocked(req.headers.cookie)) };
  });
  app.delete<{ Params: { id: string } }>("/api/categories/:id", async (req) => {
    store.deleteCategory(Number(req.params.id));
    return { categories: store.categories(gate.unlocked(req.headers.cookie)) };
  });
  app.put<{ Params: { id: string }; Body: { ids?: unknown } }>("/api/library/:id/categories", async (req, reply) => {
    const id = Number(req.params.id);
    const ids = req.body?.ids;
    if (!Number.isInteger(id) || !Array.isArray(ids) || !ids.every(Number.isInteger)) return reply.code(400).send({ error: "Send ids." });
    if (!store.inLibrary(id)) return reply.code(404).send({ error: "Add the series to your library first." });
    store.setSeriesCategories(id, ids as number[]);
    return { categories: store.seriesCategories(id) };
  });

  app.get("/api/library", async (req) => ({ items: await withPageCounts(shown(store.library(gate.unlocked(req.headers.cookie)))) }));

  app.put<{ Params: { id: string }; Body: { sourceId?: string; sourceName?: string | null; title?: string } }>(
    "/api/library/:id",
    async (req, reply) => {
      const id = Number(req.params.id);
      const { sourceId, sourceName = null, title } = req.body ?? {};
      if (!Number.isInteger(id) || id < 0 || !sourceId || !title) return reply.code(400).send({ error: "Bad request." });
      const adult = await ctx.sources.adultFor(sourceId, title);
      if (adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
      store.addToLibrary({ mangaId: id, sourceId, sourceName, title, adult });
      try {
        const chapters = await ctx.series.chaptersFor(id);
        store.setChapterNumbers(id, chapters.map((c) => c.chapterNumber));
        store.setGenres(id, (await fetchMangaDetails(config, id, fetchImpl)).genre);
      } catch (err) {
        req.log.warn(err); // Added anyway; the chapter counts fill in next time the series loads.
      }
      return { ok: true };
    },
  );

  app.delete<{ Params: { id: string } }>("/api/library/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    store.removeFromLibrary(id);
    return { ok: true };
  });

  registerLibraryBulk(app, {
    store,
    unlocked: (req) => gate.unlocked(req.headers.cookie),
    storedChapters: (id) => fetchStoredChapters(config, id, fetchImpl),
    afterRead: ctx.checks.autoDeleteFor,
    kick: () => downloader.kick(),
  });

  app.put<{ Params: { id: string }; Body: Partial<ProgressInput> }>("/api/progress/:id", async (req, reply) => {
    const id = Number(req.params.id);
    const b = req.body ?? {};
    const valid =
      Number.isInteger(id) &&
      id >= 0 &&
      Number.isInteger(b.chapterId) &&
      typeof b.chapterNumber === "number" &&
      typeof b.chapterName === "string" &&
      Number.isInteger(b.pageIndex) &&
      typeof b.pageOffset === "number";
    if (!valid) return reply.code(400).send({ error: "Bad request." });
    // Your place is the furthest you've got: opening an older chapter again (a stale link, a re-read, a late
    // save) doesn't pull it back from a later chapter you've finished. The older chapter still counts as read
    // if you finish it, and "Mark unread" still moves the place back on purpose.
    const cur = store.getProgress(id);
    const behind = !!cur && b.chapterNumber! < cur.chapterNumber && b.chapterId !== cur.chapterId && store.readChapterIds(id).includes(cur.chapterId);
    if (behind) {
      if (b.finished === true) {
        store.setChaptersRead(id, [b.chapterId!], true);
        store.recordReadNumbers(id, [b.chapterNumber!], true);
      }
      return { ok: true };
    }
    store.saveProgress(id, {
      chapterId: b.chapterId!,
      chapterNumber: b.chapterNumber!,
      chapterName: b.chapterName!,
      pageIndex: Math.max(0, b.pageIndex!),
      pageOffset: Math.min(1, Math.max(0, b.pageOffset!)),
      finished: b.finished === true,
      pageCount: Number.isInteger(b.pageCount) && b.pageCount! > 0 ? b.pageCount : undefined,
    });
    if (b.finished === true) {
      void ctx.system.syncTrackers(id, b.chapterNumber!);
      if (store.inLibrary(id)) {
        ctx.checks.autoDeleteFor(id);
        void ctx.checks.autoDownloadFor(id).catch(() => 0);
      }
    }
    return { ok: true };
  });
  const validPrefs = (v: unknown): v is ReaderPrefs =>
    typeof v === "object" && v !== null &&
    ["scroll", "paged"].includes((v as ReaderPrefs).mode) && ["ltr", "rtl"].includes((v as ReaderPrefs).direction);
  // Each device (phone, desktop, ...) keeps its own choices, since how you hold it differs. A device is
  // told apart by an id the app sends; choices made before this existed are shared and still apply.
  const deviceOf = (req: { headers: Record<string, string | string[] | undefined> }): string | null => {
    const v = req.headers["x-sapphire-device"];
    return typeof v === "string" && /^[a-z0-9-]{8,64}$/i.test(v) ? v.toLowerCase() : null;
  };
  function readerPrefs(mangaId: number, sourceId?: string | null, device: string | null = null): ReaderPrefs & { custom: boolean; level: PrefsLevel } {
    const levels: [string, PrefsLevel][] = [[`${mangaId}`, "series"]];
    if (sourceId) levels.push([`source.${sourceId}`, "source"]);
    levels.push(["default", "default"]);
    const keys: [string, PrefsLevel][] = [];
    for (const [k, level] of levels) {
      if (device) keys.push([`reader.${device}.${k}`, level]);
      keys.push([`reader.${k}`, level]);
    }
    for (const [key, level] of keys) {
      try {
        const v = JSON.parse(store.getSetting(key) ?? "null");
        if (validPrefs(v)) return { mode: v.mode, direction: v.direction, custom: level === "series", level };
      } catch {
        // Ignore a bad value.
      }
    }
    return { mode: "scroll", direction: "ltr", custom: false, level: "default" };
  }
  // `everywhere: true` (or scope "all") sets the default; scope "source" sets it for every series from this one's site.
  // With a device id these are this device's own; without one they're the shared choices.
  app.put<{ Params: { id: string }; Body: { mode?: unknown; direction?: unknown; everywhere?: unknown; scope?: unknown } }>("/api/manga/:id/reader", async (req, reply) => {
    const id = Number(req.params.id);
    const prefs = { mode: req.body?.mode, direction: req.body?.direction };
    if (!Number.isInteger(id) || !validPrefs(prefs)) return reply.code(400).send({ error: "mode is scroll or paged; direction is ltr or rtl." });
    const scope = req.body?.everywhere === true ? "all" : req.body?.scope === "source" || req.body?.scope === "all" ? req.body.scope : "series";
    const device = deviceOf(req);
    const base = device ? `reader.${device}.` : "reader.";
    const sourceId = await ctx.series.detailsFor(id).then((m) => m.sourceId, () => null);
    if (scope === "source" && !sourceId) return reply.code(502).send({ error: "Couldn't tell which source this series is from." });
    const key = scope === "all" ? `${base}default` : scope === "source" ? `${base}source.${sourceId}` : `${base}${id}`;
    store.setSetting(key, JSON.stringify({ mode: prefs.mode, direction: prefs.direction }));
    if (scope !== "series") store.deleteSetting(`${base}${id}`);
    // "All series" means all of them, so it also replaces any per-source choices.
    if (scope === "all") store.deleteSettingsLike(`${base}source.`);
    return readerPrefs(id, sourceId, device);
  });

  return { readerPrefs, deviceOf };
}
