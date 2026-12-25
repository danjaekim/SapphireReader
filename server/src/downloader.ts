import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.js";
import { engineFile } from "./engine.js";
import { fetchPageUrls } from "./search.js";
import type { Store } from "./store.js";

type FetchLike = typeof fetch;

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif", "image/svg+xml": "svg" };
const MIME: Record<string, string> = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));
const PAGE_WORKERS = 3;

export const mimeForFile = (file: string) => MIME[file.split(".").pop() ?? ""] ?? "image/jpeg";

/** Saves chapters to the NAS disk, one chapter at a time, so they open without asking the source site. */
export interface DownloadProgress {
  /** Pages saved so far, and how many there are (null until the source has given the page list). */
  done: number;
  total: number | null;
  /** When a page last arrived (or the chapter started), so a stall can be told from slow progress. */
  lastAt: string;
}

export class Downloader {
  private running: Promise<void> | null = null;
  /** Page progress of the chapter being downloaded now; kept in memory only. */
  private live = new Map<number, DownloadProgress>();
  /** The chapter being downloaded now, and how to stop it. */
  private active: { chapterId: number; mangaId: number; stop: AbortController } | null = null;
  /** The run of downloads since the queue was last empty: for the overall bar and time left. */
  private batchState: { startedAt: string; done: number; failed: number; adultDone: number; adultFailed: number; ms: number[] } | null = null;

  /** This run's totals; 18+ chapters are left out of them unless `withAdult`. */
  batch(withAdult: boolean): { startedAt: string; done: number; failed: number; avgChapterMs: number | null } | null {
    const b = this.batchState;
    if (!b) return null;
    const recent = b.ms.slice(-5);
    return {
      startedAt: b.startedAt,
      done: b.done - (withAdult ? 0 : b.adultDone),
      failed: b.failed - (withAdult ? 0 : b.adultFailed),
      avgChapterMs: recent.length ? recent.reduce((x, y) => x + y, 0) / recent.length : null,
    };
  }

  progress(chapterId: number): DownloadProgress | null {
    return this.live.get(chapterId) ?? null;
  }

  constructor(
    private config: Config,
    private store: Store,
    private root: string,
    private fetchImpl?: FetchLike,
    private log?: { warn: (o: unknown, m?: string) => void },
  ) {}

  chapterDir(mangaId: number, chapterId: number) {
    return join(this.root, String(mangaId), String(chapterId));
  }

  /** The file for one saved page, or null. */
  pageFile(mangaId: number, chapterId: number, page: number): string | null {
    const dir = this.chapterDir(mangaId, chapterId);
    if (!existsSync(dir)) return null;
    const file = readdirSync(dir).find((f) => f.split(".")[0] === String(page));
    return file ? join(dir, file) : null;
  }

  coverFile(mangaId: number): string | null {
    const dir = join(this.root, String(mangaId));
    if (!existsSync(dir)) return null;
    const file = readdirSync(dir).find((f) => f.startsWith("cover."));
    return file ? join(dir, file) : null;
  }

  /** Starts working through the queue if it isn't already. */
  kick(): void {
    this.running ??= this.loop().finally(() => {
      this.running = null;
      this.batchState = null;
    });
  }

  /** Resolves when the queue is empty (used by tests). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  private async loop(): Promise<void> {
    for (let row = this.store.nextQueuedDownload(); row; row = this.store.nextQueuedDownload()) {
      this.store.setDownloadState(row.chapterId, { status: "downloading" });
      this.live.set(row.chapterId, { done: 0, total: null, lastAt: new Date().toISOString() });
      this.batchState ??= { startedAt: new Date().toISOString(), done: 0, failed: 0, adultDone: 0, adultFailed: 0, ms: [] };
      const began = Date.now();
      const stop = new AbortController();
      this.active = { chapterId: row.chapterId, mangaId: row.mangaId, stop };
      try {
        // A slow source can sit on the page list for most of a minute; cancelling doesn't wait for it.
        const stopped = new Promise<never>((_, reject) => stop.signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
        const { pages, bytes } = await Promise.race([this.fetchChapter(row.mangaId, row.chapterId, stop.signal), stopped]);
        stop.signal.throwIfAborted();
        this.store.setDownloadState(row.chapterId, { status: "done", pages, bytes });
        this.batchState.done++;
        if (row.adult) this.batchState.adultDone++;
        this.batchState.ms.push(Date.now() - began);
      } catch (err) {
        rmSync(this.chapterDir(row.mangaId, row.chapterId), { recursive: true, force: true });
        // Cancelled: its record is already gone (or it has been queued again since, and waits its turn).
        if (stop.signal.aborted) continue;
        this.log?.warn(err, `download of chapter ${row.chapterId} failed`);
        this.store.setDownloadState(row.chapterId, { status: "failed", error: err instanceof Error ? err.message : "unknown error" });
        this.batchState.failed++;
        if (row.adult) this.batchState.adultFailed++;
      } finally {
        this.active = null;
        this.live.delete(row.chapterId);
      }
    }
  }

  /** Drops a series' waiting chapters and stops the one downloading now; returns how many were dropped. */
  cancelSeries(mangaId: number): number {
    let cancelled = this.store.clearQueuedDownloads(mangaId);
    if (this.active?.mangaId === mangaId && !this.active.stop.signal.aborted) {
      this.store.deleteDownload(this.active.chapterId);
      this.active.stop.abort();
      cancelled++;
    }
    if (this.store.downloads(true, mangaId).length === 0) rmSync(join(this.root, String(mangaId)), { recursive: true, force: true });
    return cancelled;
  }

  private async fetchChapter(mangaId: number, chapterId: number, stop: AbortSignal): Promise<{ pages: number; bytes: number }> {
    // The page list gives engine addresses like /api/read/<manga>/<chapter index>/<page>.
    const urls = await fetchPageUrls(this.config, chapterId, this.fetchImpl);
    stop.throwIfAborted();
    if (urls.length === 0) throw new Error("the source returned no pages");
    const live = this.live.get(chapterId);
    if (live) Object.assign(live, { total: urls.length, lastAt: new Date().toISOString() });
    const dir = this.chapterDir(mangaId, chapterId);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    await this.saveCover(mangaId, stop);

    let bytes = 0;
    let next = 0;
    const worker = async () => {
      for (let i = next++; i < urls.length; i = next++) {
        stop.throwIfAborted();
        const m = /^\/api\/read\/(\d+)\/(\d+)\/(\d+)$/.exec(urls[i])!;
        const res = await engineFile(this.config, `/api/v1/manga/${m[1]}/chapter/${m[2]}/page/${m[3]}`, this.fetchImpl);
        if (!res.ok) throw new Error(`page ${i + 1} answered ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        stop.throwIfAborted();
        if (buf.length === 0) throw new Error(`page ${i + 1} was empty`);
        const ext = EXT[(res.headers.get("content-type") ?? "").split(";")[0]] ?? "jpg";
        writeFileSync(join(dir, `${i}.${ext}`), buf);
        bytes += buf.length;
        if (live) Object.assign(live, { done: live.done + 1, lastAt: new Date().toISOString() });
      }
    };
    await Promise.all(Array.from({ length: Math.min(PAGE_WORKERS, urls.length) }, worker));
    return { pages: urls.length, bytes };
  }

  private async saveCover(mangaId: number, stop: AbortSignal): Promise<void> {
    if (this.coverFile(mangaId)) return;
    try {
      const res = await engineFile(this.config, `/api/v1/manga/${mangaId}/thumbnail`, this.fetchImpl);
      if (!res.ok) return;
      const ext = EXT[(res.headers.get("content-type") ?? "").split(";")[0]] ?? "jpg";
      const cover = Buffer.from(await res.arrayBuffer());
      if (!stop.aborted) writeFileSync(join(this.root, String(mangaId), `cover.${ext}`), cover);
    } catch {
      /* a missing cover isn't worth failing the chapter */
    }
  }

  /** Removes one chapter's files and record; the cover goes when the series has nothing left. */
  remove(chapterId: number): void {
    const row = this.store.getDownload(chapterId);
    if (!row) return;
    rmSync(this.chapterDir(row.mangaId, chapterId), { recursive: true, force: true });
    this.store.deleteDownload(chapterId);
    if (this.store.downloads(true, row.mangaId).length === 0) {
      rmSync(join(this.root, String(row.mangaId)), { recursive: true, force: true });
    }
  }
}
