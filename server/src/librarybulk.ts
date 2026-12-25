import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { oneCopyEach } from "./copies.js";
import type { ChapterInfo } from "./search.js";
import type { CategorySnapshot, LibraryItem, LibrarySnapshot, Store } from "./store.js";

/** How long Undo works after removing series (kept in memory only). */
const UNDO_MS = 10 * 60_000;
const UNDO_KEPT = 10;

interface Deps {
  store: Store;
  unlocked: (req: FastifyRequest) => boolean;
  /** The engine's saved chapter list. Never the source site: this can be asked for the whole library at once. */
  storedChapters: (mangaId: number) => Promise<ChapterInfo[]>;
  /** Clears read downloads, as after reading (does nothing when auto-delete is off). */
  afterRead: (mangaId: number) => void;
  /** Starts the download queue, which takes one chapter at a time. */
  kick: () => void;
}

/**
 * The Library's Select mode: one request for any number of series, saved in one go. Each answer says which series
 * it did (`done`) and which it couldn't (`failed`: gone from the library, 18+ while locked, or no saved chapters).
 */
export function registerLibraryBulk(app: FastifyInstance, { store, unlocked, storedChapters, afterRead, kick }: Deps): void {
  const idsFrom = (v: unknown): number[] | null =>
    Array.isArray(v) && v.length > 0 && v.length <= 5000 && v.every((x) => Number.isInteger(x) && x >= 0) ? [...new Set(v as number[])] : null;
  const bad = (reply: FastifyReply) => reply.code(400).send({ error: "Pick some series." });

  /** Splits what was asked for into the series in the library this browser may see, and the rest. */
  function pick(req: FastifyRequest, ids: number[]): { items: LibraryItem[]; failed: number[] } {
    const mine = new Map(store.library(unlocked(req)).map((i) => [i.mangaId, i]));
    return { items: ids.map((id) => mine.get(id)).filter((i): i is LibraryItem => i !== undefined), failed: ids.filter((id) => !mine.has(id)) };
  }

  /** Every picked series with its chapters, a few at a time; ones whose list isn't saved go to `failed`. */
  async function withChapters(items: LibraryItem[], failed: number[]): Promise<{ item: LibraryItem; chapters: ChapterInfo[] }[]> {
    const out: { item: LibraryItem; chapters: ChapterInfo[] }[] = [];
    const queue = [...items];
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const chapters = await storedChapters(item.mangaId).catch(() => [] as ChapterInfo[]);
        if (chapters.length > 0) out.push({ item, chapters });
        else failed.push(item.mangaId);
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    return out;
  }

  // Puts each series on exactly the shelves given with it (also how Undo puts them back).
  app.put<{ Body: { series?: { mangaId?: unknown; shelves?: unknown }[] } }>("/api/library-bulk/shelves", async (req, reply) => {
    const series = Array.isArray(req.body?.series) ? req.body.series : [];
    const ids = idsFrom(series.map((s) => s?.mangaId));
    if (!ids || !series.every((s) => Array.isArray(s.shelves) && s.shelves.every(Number.isInteger))) return bad(reply);
    const { items, failed } = pick(req, ids);
    const shelves = new Map(series.map((s) => [s.mangaId as number, s.shelves as number[]]));
    store.transaction(() => {
      for (const i of items) store.setSeriesCategories(i.mangaId, shelves.get(i.mangaId)!);
    });
    return { done: items.map((i) => i.mangaId), failed };
  });

  // Everything out so far counts as read, and your place moves to the last chapter.
  app.post<{ Body: { ids?: unknown } }>("/api/library-bulk/read", async (req, reply) => {
    const ids = idsFrom(req.body?.ids);
    if (!ids) return bad(reply);
    const { items, failed } = pick(req, ids);
    const ready = await withChapters(items, failed);
    let chapters = 0;
    store.transaction(() => {
      for (const { item, chapters: all } of ready) {
        const id = item.mangaId;
        const read = new Set(store.readChapterIds(id));
        const fresh = all.filter((c) => !read.has(c.id));
        chapters += fresh.length;
        store.setChaptersRead(id, fresh.map((c) => c.id), true);
        store.recordReadNumbers(id, all.map((c) => c.chapterNumber), true);
        const last = oneCopyEach(all, store.getSetting(`chapter_copies.${id}`)).reduce((a, b) => (b.chapterNumber > a.chapterNumber ? b : a));
        const place = store.getProgress(id);
        if (!place || last.chapterNumber > place.chapterNumber) {
          store.saveProgress(id, { chapterId: last.id, chapterNumber: last.chapterNumber, chapterName: last.name, pageIndex: 0, pageOffset: 0, finished: true });
        }
      }
    });
    for (const { item } of ready) afterRead(item.mangaId);
    return { done: ready.map((r) => r.item.mangaId), failed, chapters };
  });

  // The unread chapters by the library's own rule (past the furthest one you've finished) join the NAS queue.
  app.post<{ Body: { ids?: unknown } }>("/api/library-bulk/download", async (req, reply) => {
    const ids = idsFrom(req.body?.ids);
    if (!ids) return bad(reply);
    const { items, failed } = pick(req, ids);
    const ready = await withChapters(items, failed);
    let queued = 0;
    store.transaction(() => {
      for (const { item, chapters: all } of ready) {
        const read = new Set(store.readChapterIds(item.mangaId));
        const readNumbers = new Set([...store.readNumbersOf(item.mangaId), ...all.filter((c) => read.has(c.id)).map((c) => c.chapterNumber)]);
        const past = Math.max(item.readThrough ?? -Infinity, ...readNumbers);
        const place = item.progress?.chapterNumber ?? -Infinity;
        const unread = oneCopyEach(all, store.getSetting(`chapter_copies.${item.mangaId}`)).filter(
          (c) => !read.has(c.id) && (c.chapterNumber < 0 ? past === -Infinity && place === -Infinity : c.chapterNumber > past && c.chapterNumber >= place),
        );
        queued += store.queueDownloads(
          { mangaId: item.mangaId, title: item.title, sourceName: item.sourceName, adult: item.adult },
          unread.map((c) => ({ id: c.id, name: c.name, number: c.chapterNumber })),
        );
      }
    });
    kick();
    return { done: ready.map((r) => r.item.mangaId), failed, queued };
  });

  // A deleted shelf is kept the same way, so one tap brings it back with its series (18+ ones too, unseen).
  const shelvesGone = new Map<string, { at: number; shelf: CategorySnapshot }>();
  app.delete<{ Params: { id: string } }>("/api/library-bulk/shelf/:id", async (req) => {
    const shelf = store.takeCategory(Number(req.params.id));
    const undo = randomUUID();
    if (shelf) shelvesGone.set(undo, { at: Date.now(), shelf });
    for (const [key, r] of shelvesGone) if (shelvesGone.size > UNDO_KEPT || Date.now() - r.at > UNDO_MS) shelvesGone.delete(key);
    return { categories: store.categories(unlocked(req)), undo };
  });
  app.post<{ Body: { undo?: unknown } }>("/api/library-bulk/shelf-restore", async (req, reply) => {
    const key = String(req.body?.undo ?? "");
    const r = shelvesGone.get(key);
    if (!r || Date.now() - r.at > UNDO_MS) return reply.code(404).send({ error: "It's too late to undo that. Make the shelf again." });
    store.restoreCategory(r.shelf);
    shelvesGone.delete(key);
    return { categories: store.categories(unlocked(req)) };
  });

  const removed = new Map<string, { at: number; series: LibrarySnapshot[] }>();

  // Reading history stays, as when removing one. `undo` brings the lot back, shelves included.
  app.post<{ Body: { ids?: unknown } }>("/api/library-bulk/remove", async (req, reply) => {
    const ids = idsFrom(req.body?.ids);
    if (!ids) return bad(reply);
    const { items, failed } = pick(req, ids);
    const undo = randomUUID();
    store.transaction(() => {
      removed.set(undo, { at: Date.now(), series: store.librarySnapshot(items.map((i) => i.mangaId)) });
      for (const i of items) store.removeFromLibrary(i.mangaId);
    });
    for (const [key, r] of removed) if (removed.size > UNDO_KEPT || Date.now() - r.at > UNDO_MS) removed.delete(key);
    return { done: items.map((i) => i.mangaId), failed, undo };
  });

  app.post<{ Body: { undo?: unknown } }>("/api/library-bulk/restore", async (req, reply) => {
    const key = String(req.body?.undo ?? "");
    const r = removed.get(key);
    if (!r || Date.now() - r.at > UNDO_MS) return reply.code(404).send({ error: "It's too late to undo that. Add the series again from History." });
    if (r.series.some((s) => s.row.adult === 1) && !unlocked(req)) return reply.code(403).send({ error: "18+ mode is locked." });
    store.transaction(() => store.restoreLibrary(r.series));
    removed.delete(key);
    return { done: r.series.map((s) => s.row.manga_id as number), failed: [] };
  });
}
