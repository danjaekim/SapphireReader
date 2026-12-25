import { createReadStream } from "node:fs";
import { type ChapterInfo, displayTitle, fetchPageUrls, fetchStoredChapters } from "../search.js";
import type { DownloadRow } from "../store.js";
import { engineFile } from "../engine.js";
import type { FastifyReply } from "fastify";
import { mimeForFile } from "../downloader.js";
import { type AppContext } from "./context.js";

export function downloadsRoutes(ctx: AppContext) {
  const { app, config, store, fetchImpl, gate, downloader } = ctx;

  // ---- Downloads ----
  app.get("/api/downloads", async (req) => {
    const items = store.downloads(gate.unlocked(req.headers.cookie)).map((d) => ({ ...d, mangaTitle: displayTitle(d.mangaTitle), progress: d.status === "downloading" ? downloader.progress(d.chapterId) : null }));
    return { items, totalBytes: items.reduce((n, d) => n + d.bytes, 0), queue: queueOverview(gate.unlocked(req.headers.cookie)) };
  });

  // Drops every chapter still waiting in the NAS queue (the one downloading now finishes).
  app.delete("/api/downloads/queue", async () => ({ cleared: store.clearQueuedDownloads() }));

  // Cancels one series' downloads: the waiting ones and the one downloading now. Saved chapters stay.
  app.delete<{ Params: { id: string } }>("/api/manga/:id/downloads/queue", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    return { cancelled: downloader.cancelSeries(id) };
  });

  /**
   * The queue at a glance while it's working: this run's chapters done and failed, the one downloading now with
   * its pages, the ones waiting in order, and a time-left guess from the last few chapters. Null when idle.
   * While locked, 18+ chapters aren't counted or named at all.
   */
  function queueOverview(unlocked: boolean) {
    // Locked: 18+ chapters are left out entirely, not even counted.
    const visible = (d: DownloadRow) => unlocked || !d.adult;
    // Chapters resting before another try aren't part of the run; the list shows when each goes again.
    const now = new Date().toISOString();
    const waitingAll = store.queuedDownloads().filter((d) => visible(d) && !(d.retryAt && d.retryAt > now));
    const currentRow = store.downloads(true).find((d) => d.status === "downloading" && visible(d)) ?? null;
    const b = downloader.batch(unlocked);
    if (!currentRow && waitingAll.length === 0) return null;
    const left = waitingAll.length + (currentRow ? 1 : 0);
    const name = (d: DownloadRow) => ({ chapterId: d.chapterId, mangaId: d.mangaId, mangaTitle: displayTitle(d.mangaTitle), chapterName: d.chapterName, chapterNumber: d.chapterNumber });
    const p = currentRow ? downloader.progress(currentRow.chapterId) : null;
    const partOfCurrent = p?.total ? p.done / p.total : 0;
    return {
      done: b?.done ?? 0,
      failed: b?.failed ?? 0,
      total: (b?.done ?? 0) + (b?.failed ?? 0) + left,
      waitingCount: waitingAll.length,
      series: new Set([...waitingAll, ...(currentRow ? [currentRow] : [])].map((d) => d.mangaId)).size,
      current: currentRow ? { ...name(currentRow), progress: p } : null,
      waiting: waitingAll.map(name).slice(0, 50),
      etaMs: b?.avgChapterMs ? Math.round(b.avgChapterMs * (left - partOfCurrent)) : null,
    };
  }


  // Which of one series' chapters are saved (for the chapter list and the reader).
  app.get<{ Params: { id: string } }>("/api/manga/:id/downloads", async (req) => ({
    items: store.downloads(true, Number(req.params.id)).map((d) => ({ chapterId: d.chapterId, status: d.status, error: d.error, retryAt: d.retryAt, progress: d.status === "downloading" ? downloader.progress(d.chapterId) : null })),
  }));

  app.post<{
    Body: {
      mangaId?: unknown;
      title?: unknown;
      sourceId?: unknown;
      sourceName?: unknown;
      chapters?: { id?: unknown; name?: unknown; number?: unknown }[];
    };
  }>("/api/downloads", async (req, reply) => {
    const b = req.body ?? {};
    const chapters = Array.isArray(b.chapters) ? b.chapters : [];
    const valid =
      Number.isInteger(b.mangaId) &&
      typeof b.title === "string" &&
      chapters.length > 0 &&
      chapters.length <= 500 &&
      chapters.every((c) => Number.isInteger(c.id) && typeof c.name === "string" && typeof c.number === "number");
    if (!valid) return reply.code(400).send({ error: "Bad request." });
    const sourceId = String(b.sourceId ?? "");
    const adult = await ctx.sources.adultFor(sourceId, b.title as string);
    if (adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    const queued = store.queueDownloads(
      { mangaId: b.mangaId as number, title: b.title as string, sourceName: typeof b.sourceName === "string" ? b.sourceName : null, adult },
      chapters.map((c) => ({ id: c.id as number, name: c.name as string, number: c.number as number })),
    );
    downloader.tryAgain({ mangaId: b.mangaId as number, sourceName: typeof b.sourceName === "string" ? b.sourceName : null });
    return { queued };
  });

  // Tries a failed chapter (or one waiting for its next try) again now.
  app.post<{ Params: { id: string } }>("/api/downloads/:id/retry", async (req, reply) => {
    const id = Number(req.params.id);
    const row = Number.isInteger(id) ? store.getDownload(id) : null;
    if (!row) return reply.code(404).send({ error: "That download is gone." });
    if (row.adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    if (store.retryDownload(id)) downloader.tryAgain(row);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/downloads/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: "Bad id." });
    const row = store.getDownload(id);
    if (row?.status === "downloading") return reply.code(409).send({ error: "That chapter is downloading right now." });
    downloader.remove(id);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/downloads/series/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: "Bad id." });
    for (const d of store.downloads(true, id)) if (d.status !== "downloading") downloader.remove(d.chapterId);
    return { ok: true };
  });

  interface PageImage { type: string; body: Buffer }
  /** One page image from the engine, or null when it has none to give (an error page or an empty answer counts as none). */
  async function pageImage(manga: string, chapter: string, page: string): Promise<PageImage | null> {
    try {
      // Slow sources queue their images, so a page gets longer than a cover does.
      const res = await engineFile(config, `/api/v1/manga/${manga}/chapter/${chapter}/page/${page}`, fetchImpl, 60000);
      const type = res.headers.get("content-type") ?? "image/jpeg";
      if (!res.ok || /^(text\/|application\/json)/i.test(type)) return null;
      const body = Buffer.from(await res.arrayBuffer());
      return body.length > 0 ? { type, body } : null;
    } catch (err) {
      app.log.warn(err, "a page image didn't load");
      return null;
    }
  }
  // Image links from a source can expire while the engine still holds on to them, so asking for the same page
  // again keeps failing. Fetching the chapter's page list again gives the engine fresh links. Several pages
  // usually fail together, so they share one refresh.
  const PAGE_REFRESH_MS = 10_000;
  const pageRefreshes = new Map<number, { at: number; urls: Promise<string[]> }>();
  function refreshedPages(chapterId: number): Promise<string[]> {
    const now = Date.now();
    for (const [id, r] of pageRefreshes) if (now - r.at >= PAGE_REFRESH_MS) pageRefreshes.delete(id);
    const recent = pageRefreshes.get(chapterId);
    if (recent) return recent.urls;
    const urls = fetchPageUrls(config, chapterId, fetchImpl);
    pageRefreshes.set(chapterId, { at: now, urls });
    return urls;
  }
  /** A page by chapter id, after refreshing the chapter's links. `allowed` checks the series it turns out to belong to. */
  async function refreshedPage(chapterId: number, page: number, allowed: (mangaId: number) => boolean): Promise<PageImage | null> {
    try {
      const m = /^\/api\/read\/(\d+)\/(\d+)\/(\d+)$/.exec((await refreshedPages(chapterId))[page] ?? "");
      return m && allowed(Number(m[1])) ? await pageImage(m[1], m[2], m[3]) : null;
    } catch (err) {
      app.log.warn(err, `couldn't refresh the pages of chapter ${chapterId}`);
      return null;
    }
  }
  const sendPage = (reply: FastifyReply, image: PageImage) =>
    reply.header("content-type", image.type).header("cache-control", "public, max-age=604800, immutable").send(image.body);

  // A saved page, served from the NAS disk. If the download has been removed since the chapter was opened (it's
  // cleaned up once read), the page comes from the source instead. So does a second retry, in case the file is bad.
  app.get<{ Params: { chapter: string; page: string }; Querystring: { retry?: string } }>("/api/dl/:chapter/:page", async (req, reply) => {
    if (![req.params.chapter, req.params.page].every((v) => /^\d+$/.test(v))) return reply.code(404).send({ error: "Page not saved." });
    const chapter = Number(req.params.chapter);
    const page = Number(req.params.page);
    const row = store.getDownload(chapter);
    const unlocked = gate.unlocked(req.headers.cookie);
    if (row?.adult && !unlocked) return reply.code(403).send({ error: "18+ mode is locked." });
    const file = row?.status === "done" ? downloader.pageFile(row.mangaId, chapter, page) : null;
    if (!file || Number(req.query.retry) >= 2) {
      const image = await refreshedPage(chapter, page, (mangaId) => unlocked || !store.knownAdult(mangaId));
      if (image) return sendPage(reply, image);
    }
    if (!file) return reply.code(404).header("cache-control", "no-store").send({ error: "Page not saved." });
    return reply.header("content-type", mimeForFile(file)).header("cache-control", "public, max-age=604800, immutable").send(createReadStream(file));
  });

  app.get<{ Params: { id: string } }>("/api/chapters/:id/pages", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    const unlocked = gate.unlocked(req.headers.cookie);
    const fromDisk = (d: DownloadRow) => ({ pages: Array.from({ length: d.pages }, (_, i) => `/api/dl/${d.chapterId}/${i}`), downloaded: true });
    const saved = store.getDownload(id);
    if (saved?.adult && !unlocked) return reply.code(403).send({ error: "18+ mode is locked." });
    if (saved?.status === "done" && saved.pages > 0) return fromDisk(saved);
    // Which chapter of which series this is: your saved place knows, even for an id the engine has since replaced.
    const place = store.progressAt(id);
    if (place && (unlocked || !store.knownAdult(place.mangaId))) {
      const stored = await fetchStoredChapters(config, place.mangaId, fetchImpl).catch(() => [] as ChapterInfo[]);
      if (stored.length > 0 && !stored.some((c) => c.id === id)) {
        const now = ctx.series.sameNumber(place.mangaId, stored, place.chapterNumber);
        ctx.series.syncReading(place.mangaId, stored);
        // The reader goes on to the chapter's current id.
        if (now) return { pages: [], movedTo: now.id };
      }
    }
    try {
      return { pages: await fetchPageUrls(config, id, fetchImpl) };
    } catch (err) {
      req.log.error(err);
      // The source is out of reach: another copy of this chapter saved on the NAS will do.
      let known = place ? { mangaId: place.mangaId, chapterNumber: place.chapterNumber } : null;
      for (const [mangaId, c] of ctx.series.chapterCache) {
        if (known) break;
        const hit = c.value.find((x) => x.id === id);
        if (hit) known = { mangaId, chapterNumber: hit.chapterNumber };
      }
      const wanted = Number(req.headers["x-sapphire-series"]);
      if (!known && Number.isInteger(wanted) && wanted > 0) {
        const hit = (await fetchStoredChapters(config, wanted, fetchImpl).catch(() => [] as ChapterInfo[])).find((x) => x.id === id);
        if (hit) known = { mangaId: wanted, chapterNumber: hit.chapterNumber };
      }
      const other =
        known && known.chapterNumber >= 0
          ? store.downloads(unlocked, known.mangaId).find((d) => d.status === "done" && d.pages > 0 && d.chapterNumber === known!.chapterNumber)
          : undefined;
      if (other) return fromDisk(other);
      return reply.code(502).send({ error: "Couldn't load this chapter's pages from the source." });
    }
  });

  // One page image, proxied so the engine never has to be reachable from the reading device. A retry names its
  // chapter (?retry=N&chapter=<id>), which refreshes the chapter's image links first.
  app.get<{ Params: { manga: string; chapter: string; page: string }; Querystring: { retry?: string; chapter?: string } }>(
    "/api/read/:manga/:chapter/:page",
    async (req, reply) => {
      const { manga, chapter, page } = req.params;
      if (![manga, chapter, page].every((v) => /^\d+$/.test(v))) return reply.code(400).send({ error: "Bad address." });
      const chapterId = req.query.retry && /^\d+$/.test(req.query.chapter ?? "") ? Number(req.query.chapter) : null;
      const image =
        (chapterId !== null ? await refreshedPage(chapterId, Number(page), (id) => id === Number(manga)) : null) ??
        (await pageImage(manga, chapter, page));
      if (!image) return reply.code(502).header("cache-control", "no-store").send({ error: "Page unavailable." });
      return sendPage(reply, image);
    },
  );
}
