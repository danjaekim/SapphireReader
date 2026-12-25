import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.js";
import { engineFile } from "./engine.js";
import { fetchPageUrls } from "./search.js";
import type { DownloadRow, Store } from "./store.js";

type FetchLike = typeof fetch;

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif", "image/svg+xml": "svg" };
const MIME: Record<string, string> = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));
const PAGE_WORKERS = 3;
/** Pages from slow sources queue in the engine, so they get as long as they do in the reader. */
const PAGE_TIMEOUT_MS = 60_000;
const MIN = 60_000;

/** A page the source refused outright (blocked, or asked for a break): asking again right away only makes it worse. */
class RefusedError extends Error {}
const refused = (status: number) => status === 403 || status === 429 || status === 503;

/** A source that keeps failing: which chapters failed since it last worked, how often it was rested, and until when. */
interface SourceTrouble {
  chapters: Set<number>;
  rests: number;
  until: number;
}
/** This many different chapters failing in a row means the source is the problem, not the chapter. */
const SOURCE_FAILURES = 3;

export const mimeForFile = (file: string) => MIME[file.split(".").pop() ?? ""] ?? "image/jpeg";

export interface DownloadProgress {
  /** Pages saved so far, and how many there are (null until the source has given the page list). */
  done: number;
  total: number | null;
  /** When a page last arrived (or the chapter started), so a stall can be told from slow progress. */
  lastAt: string;
}

const sourceKey = (d: Pick<DownloadRow, "sourceName" | "mangaId">) => d.sourceName ?? `series ${d.mangaId}`;

const sleep = (ms: number, stop: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t);
      stop.removeEventListener("abort", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    stop.addEventListener("abort", done, { once: true });
  });

/**
 * Saves chapters to the NAS disk, one chapter at a time, so they open without asking the source site. Failures try
 * again by themselves a few times, with growing waits (saved with the queue, so they survive a restart).
 */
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

  /** How long to wait before trying again: a page, a chapter, a whole source. When a list runs out, it gives up. */
  waits = { pageMs: [2_000, 6_000], chapterMs: [MIN, 10 * MIN, 60 * MIN], sourceMs: [15 * MIN, 60 * MIN, 180 * MIN] };
  private trouble = new Map<string, SourceTrouble>();
  /** Wakes the queue when the next resting chapter is due. */
  private wake: NodeJS.Timeout | null = null;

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
      this.wakeLater();
    });
  }

  /** You asked for this source's chapters yourself: forget its trouble and go straight away. */
  tryAgain(d: Pick<DownloadRow, "sourceName" | "mangaId">): void {
    this.trouble.delete(sourceKey(d));
    this.kick();
  }

  /** Stops waiting to retry (the app is closing). */
  stop(): void {
    this.stopped = true;
    if (this.wake) clearTimeout(this.wake);
  }
  private stopped = false;

  private wakeLater(): void {
    if (this.wake) clearTimeout(this.wake);
    this.wake = null;
    if (this.stopped) return;
    const at = this.store.nextRetryAt();
    if (!at) return;
    this.wake = setTimeout(() => this.kick(), Math.max(250, Date.parse(at) - Date.now()));
    this.wake.unref();
  }

  /** Resolves when the queue is empty (used by tests). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  private async loop(): Promise<void> {
    for (let row = this.store.nextQueuedDownload(); row; row = this.store.nextQueuedDownload()) {
      const held = this.trouble.get(sourceKey(row))?.until ?? 0;
      if (held > Date.now()) {
        this.store.restDownload(row.chapterId, new Date(held));
        continue;
      }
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
        this.trouble.delete(sourceKey(row));
        this.batchState.done++;
        if (row.adult) this.batchState.adultDone++;
        this.batchState.ms.push(Date.now() - began);
      } catch (err) {
        rmSync(this.chapterDir(row.mangaId, row.chapterId), { recursive: true, force: true });
        // Cancelled: its record is already gone (or it has been queued again since, and waits its turn).
        if (stop.signal.aborted) continue;
        this.log?.warn(err, `download of chapter ${row.chapterId} failed`);
        const error = err instanceof Error ? err.message : "unknown error";
        const wait = this.waits.chapterMs[row.attempts];
        // Not counted as failed while it still gets another try.
        if (wait !== undefined) this.store.restDownload(row.chapterId, new Date(Date.now() + wait), { error, attempts: row.attempts + 1 });
        else {
          this.store.setDownloadState(row.chapterId, { status: "failed", error });
          this.countFailed(row);
        }
        this.sourceFailed(row);
      } finally {
        this.active = null;
        this.live.delete(row.chapterId);
      }
    }
  }

  private countFailed(row: DownloadRow): void {
    if (!this.batchState) return;
    this.batchState.failed++;
    if (row.adult) this.batchState.adultFailed++;
  }

  /** Rests a source whose chapters keep failing, longer each time, and in the end gives up on what's still waiting. */
  private sourceFailed(row: DownloadRow): void {
    const key = sourceKey(row);
    const t = this.trouble.get(key) ?? { chapters: new Set<number>(), rests: 0, until: 0 };
    this.trouble.set(key, t);
    t.chapters.add(row.chapterId);
    if (t.chapters.size < SOURCE_FAILURES) return;
    const wait = this.waits.sourceMs[t.rests++];
    if (wait !== undefined) {
      t.until = Date.now() + wait;
      return;
    }
    for (const d of this.store.queuedDownloads()) {
      if (sourceKey(d) !== key) continue;
      this.store.setDownloadState(d.chapterId, { status: "failed", error: d.error ?? `${d.sourceName ?? "The source"} kept failing` });
      this.countFailed(d);
    }
    this.trouble.delete(key);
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
    // Image links can expire; when pages fail, the page list is asked for once more, which gives the engine new ones.
    let fresh: Promise<string[]> | null = null;
    const freshUrls = () => (fresh ??= fetchPageUrls(this.config, chapterId, this.fetchImpl).catch(() => urls));
    // One page giving up stops the others, so a failed chapter doesn't go on asking the source.
    let gaveUp = false;
    const page = async (i: number) => {
      for (let attempt = 0; ; attempt++) {
        try {
          const from = attempt === 0 ? urls : await freshUrls();
          stop.throwIfAborted();
          return await this.fetchPage(from[i] ?? urls[i], i);
        } catch (err) {
          const wait = this.waits.pageMs[attempt];
          if (stop.aborted || gaveUp || err instanceof RefusedError || wait === undefined) throw err;
          await sleep(wait, stop);
        }
      }
    };
    const worker = async () => {
      for (let i = next++; i < urls.length && !gaveUp; i = next++) {
        stop.throwIfAborted();
        const { buf, ext } = await page(i).catch((err: unknown) => {
          gaveUp = true;
          throw err;
        });
        stop.throwIfAborted();
        if (gaveUp) return;
        writeFileSync(join(dir, `${i}.${ext}`), buf);
        bytes += buf.length;
        if (live) Object.assign(live, { done: live.done + 1, lastAt: new Date().toISOString() });
      }
    };
    await Promise.all(Array.from({ length: Math.min(PAGE_WORKERS, urls.length) }, worker));
    return { pages: urls.length, bytes };
  }

  private async fetchPage(url: string, i: number): Promise<{ buf: Buffer; ext: string }> {
    const m = /^\/api\/read\/(\d+)\/(\d+)\/(\d+)$/.exec(url)!;
    const res = await engineFile(this.config, `/api/v1/manga/${m[1]}/chapter/${m[2]}/page/${m[3]}`, this.fetchImpl, PAGE_TIMEOUT_MS);
    if (!res.ok) throw new (refused(res.status) ? RefusedError : Error)(`page ${i + 1} answered ${res.status}`);
    const type = (res.headers.get("content-type") ?? "").split(";")[0];
    // An error page with a "fine" status would otherwise be saved as the page's picture.
    if (/^(text\/|application\/json)/i.test(type)) throw new Error(`page ${i + 1} wasn't an image`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) throw new Error(`page ${i + 1} was empty`);
    return { buf, ext: EXT[type] ?? "jpg" };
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
