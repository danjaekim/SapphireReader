import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Store } from "./store.js";

/** Series 10, whose source is down (Cloudflare): only the engine's saved copy answers. Chapters 1 to 5 have ids 901 to 905. */
async function setup(opts: { sourceUp?: boolean; hangPages?: boolean } = {}) {
  const chapters = [1, 2, 3, 4, 5].map((n) => ({ id: 900 + n, name: `Chapter ${n}`, chapterNumber: n, uploadDate: "1700000000000", scanlator: "official" }));
  const manga = { id: 10, sourceId: "2", title: "Absolute Regression", thumbnailUrl: null, author: null, artist: null, description: "", genre: [], status: "UNKNOWN", initialized: true };
  const calls: string[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const json = (data: unknown) => new Response(JSON.stringify({ data }));
    if (/\/(page|thumbnail)/.test(String(url))) return new Response(new Uint8Array([1, 2]), { headers: { "content-type": "image/png" } });
    const q = init?.body ? String(JSON.parse(String(init.body)).query ?? "") : "";
    if (q.includes("fetchChapterPages")) {
      calls.push("pages");
      if (opts.hangPages) await new Promise((r) => setTimeout(r, 400));
      if (opts.sourceUp) return json({ fetchChapterPages: { pages: ["/api/v1/manga/10/chapter/1/page/0"] } });
    }
    if (q.includes("fetchChapters") && opts.sourceUp) return json({ fetchChapters: { chapters } });
    if (/fetchChapter|fetchManga/.test(q)) return new Response(JSON.stringify({ errors: [{ message: "eu.kanade.tachiyomi.network.interceptor.CFClearance$CloudflareBypassException" }] }));
    if (q.includes("chapters(condition")) return json({ chapters: { nodes: chapters } });
    if (q.includes("manga(id")) return json({ manga });
    if (q.includes("sources")) return json({ sources: { nodes: [{ id: "2", name: "MangaFire", lang: "en", isNsfw: false }] } });
    return new Response("unexpected", { status: 500 });
  }) as unknown as typeof fetch;
  const store = new Store(":memory:");
  store.addToLibrary({ mangaId: 10, sourceId: "2", sourceName: "MangaFire", title: "Absolute Regression", adult: false });
  const config = loadConfig({ WEB_DIR: "./does-not-exist", DATA_DIR: mkdtempSync(join(tmpdir(), "sapphire-ids-")) });
  const app = await buildApp(config, { fetchImpl: f, store });
  return { app, store, calls };
}
/** Read up to chapter 4 when the chapters still had their old ids (101 to 105). */
function readUnderOldIds(store: Store) {
  for (const n of [1, 2, 3, 4]) store.saveProgress(10, { chapterId: 100 + n, chapterNumber: n, chapterName: `Chapter ${n}`, pageIndex: 3, pageOffset: 0.5, finished: true });
}
const savedChapter = (store: Store, id: number, n: number) => {
  store.queueDownloads({ mangaId: 10, title: "Absolute Regression", sourceName: "MangaFire", adult: false }, [{ id, name: `Chapter ${n}`, number: n }]);
  store.setDownloadState(id, { status: "done", pages: 2, bytes: 2 });
};

describe("a source that is down, with new chapter ids", () => {
  it("the saved series page still knows what you've read, and your place", async () => {
    const { app, store } = await setup();
    readUnderOldIds(store);
    const body = (await app.inject({ url: "/api/manga/10/saved" })).json();
    const read = new Set(body.readChapterIds);
    expect(body.chapters.filter((c: { id: number }) => !read.has(c.id)).map((c: { id: number }) => c.id)).toEqual([905]);
    expect(body.progress).toMatchObject({ chapterId: 904, chapterNumber: 4, pageIndex: 3 });
  });

  it("opening your place by its old id leads to the chapter's new one", async () => {
    const { app, store } = await setup();
    readUnderOldIds(store);
    expect((await app.inject({ url: "/api/chapters/104/pages" })).json()).toEqual({ pages: [], movedTo: 904 });
  });

  it("another copy of the chapter saved on the NAS opens when the source fails", async () => {
    const { app, store } = await setup();
    savedChapter(store, 805, 5);
    const headers = { "x-sapphire-series": "10" };
    expect((await app.inject({ url: "/api/chapters/905/pages", headers })).json()).toEqual({ pages: ["/api/dl/805/0", "/api/dl/805/1"], downloaded: true });
    expect((await app.inject({ url: "/api/chapters/904/pages", headers })).statusCode).toBe(502);
  });

  it("chapters can be marked read and unread", async () => {
    const { app, store } = await setup();
    const mark = (chapterIds: number[], read: boolean) => app.inject({ method: "POST", url: "/api/manga/10/read", payload: { chapterIds, read } });
    const r = await mark([901, 902], true);
    expect(r.statusCode).toBe(200);
    expect(r.json().readChapterIds).toEqual([901, 902]);
    await mark([902], false);
    // It stays unread on the next open.
    expect((await app.inject({ url: "/api/manga/10/saved" })).json().readChapterIds).toEqual([901]);
    expect(store.library(true)[0].progress?.chapterNumber).toBe(1);
  });

  it("says what to do when the site refuses the request", async () => {
    const { app } = await setup();
    expect((await app.inject({ url: "/api/manga/10" })).json().detail).toBe("The site refused the request. It may want a puzzle solved, or its extension may need an update on the Sources page.");
  });
});

describe("cancelling a series' downloads", () => {
  it("drops the waiting ones and the one in progress, and keeps saved chapters and other series", async () => {
    const { app, store, calls } = await setup({ sourceUp: true, hangPages: true });
    savedChapter(store, 901, 1);
    const payload = { mangaId: 10, title: "Absolute Regression", sourceId: "2", sourceName: "MangaFire", chapters: [2, 3, 4].map((n) => ({ id: 900 + n, name: `Chapter ${n}`, number: n })) };
    await app.inject({ method: "POST", url: "/api/downloads", payload });
    await app.inject({ method: "POST", url: "/api/downloads", payload: { ...payload, mangaId: 11, title: "Other", chapters: [{ id: 950, name: "Chapter 1", number: 1 }] } });
    await new Promise((r) => setTimeout(r, 50));
    const t0 = Date.now();
    expect((await app.inject({ method: "DELETE", url: "/api/manga/10/downloads/queue" })).json()).toEqual({ cancelled: 3 });
    expect(store.downloads(true, 10).map((d) => d.chapterId)).toEqual([901]);
    await app.downloader.idle();
    expect(store.getDownload(950)?.status).toBe("done");
    expect(calls).toHaveLength(2);
    // The other series didn't wait for the cancelled chapter's page list.
    expect(Date.now() - t0).toBeLessThan(700);
    expect(app.downloader.pageFile(10, 902, 0)).toBeNull();
  });
});

describe("switching a series to another source while its own is down", () => {
  const post = (app: Awaited<ReturnType<typeof setup>>["app"], id: number, payload: object) => app.inject({ method: "POST", url: `/api/manga/${id}/switch`, payload });
  const known = (store: Store) =>
    store.rememberListings("absolute regression", [
      { mangaId: 10, title: "Absolute Regression", sourceId: "2", sourceName: "MangaFire" },
      { mangaId: 20, title: "Absolute Regression", sourceId: "2", sourceName: "Asura Scans" },
    ]);

  it("moves the library entry, shelves, read chapters and place, says where the chapter is, and can go back", async () => {
    const { app, store } = await setup();
    readUnderOldIds(store);
    known(store);
    const shelf = store.createCategory("Reading");
    store.setSeriesCategories(10, [shelf]);
    expect((await post(app, 10, { to: 20, chapterNumber: 5 })).json()).toEqual({ mangaId: 20, chapterId: 905, inLibrary: true });
    expect(store.library(true)).toMatchObject([{ mangaId: 20, sourceName: "Asura Scans", unread: 1, progress: { chapterNumber: 4 } }]);
    expect(store.readChapterIds(20)).toEqual([901, 902, 903, 904]);
    expect(store.seriesCategories(20)).toEqual([shelf]);
    await post(app, 20, { to: 10 });
    expect(store.library(true)).toMatchObject([{ mangaId: 10, progress: { chapterNumber: 4 } }]);
  });

  it("only goes to listings known to be the same series", async () => {
    const { app, store } = await setup();
    known(store);
    expect((await post(app, 10, { to: 99 })).statusCode).toBe(404);
    expect((await post(app, 10, { to: 10 })).statusCode).toBe(400);
    store.putSeriesAdult(20, true, "test");
    expect((await post(app, 10, { to: 20 })).statusCode).toBe(403);
    expect(store.library(true)[0].mangaId).toBe(10);
  });
});
