import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Store } from "./store.js";

/** Series 1 to 3 with chapters 1 to 5 saved in the engine; series 4 has none saved. Counts calls to source sites. */
function engine() {
  const asked: string[] = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body ?? "{}")) as { query: string; variables: { id: number } };
    if (query.includes("chapters(condition")) {
      const nodes = variables.id === 4 ? [] : [1, 2, 3, 4, 5].map((n) => ({ id: variables.id * 100 + n, name: `Chapter ${n}`, chapterNumber: n, uploadDate: "0", scanlator: null }));
      return new Response(JSON.stringify({ data: { chapters: { nodes } } }));
    }
    asked.push(query);
    return new Response("nope", { status: 500 });
  }) as typeof fetch;
  return { asked, fetchImpl };
}

async function setup() {
  const store = new Store(":memory:");
  const { asked, fetchImpl } = engine();
  const config = loadConfig({ WEB_DIR: "./does-not-exist", DATA_DIR: mkdtempSync(join(tmpdir(), "sapphire-")) });
  const app = await buildApp(config, { fetchImpl, store });
  for (const id of [1, 2, 3, 4]) {
    store.addToLibrary({ mangaId: id, sourceId: "1", sourceName: "Asura", title: `Series ${id}` });
    store.setChapterNumbers(id, id === 4 ? [] : [1, 2, 3, 4, 5]);
  }
  store.addToLibrary({ mangaId: 9, sourceId: "3", sourceName: "ToonGod", title: "Hidden", adult: true });
  const call = async (url: string, payload: object, method: "POST" | "PUT" = "POST") => {
    const r = await app.inject({ method, url: `/api/library-bulk/${url}`, payload });
    return { status: r.statusCode, ...r.json() };
  };
  const item = (id: number) => store.library(true).find((i) => i.mangaId === id);
  return { app, store, asked, call, item };
}

describe("library bulk actions", () => {
  it("undoes deleting a shelf: same name, place and series", async () => {
    const { app, store, call, item } = await setup();
    const [a, b, c] = ["Reading", "Dropped", "Later"].map((n) => store.createCategory(n));
    store.setSeriesCategories(1, [b, c]);
    store.setSeriesCategories(9, [b]);
    const gone = (await app.inject({ method: "DELETE", url: `/api/library-bulk/shelf/${b}` })).json();
    expect(gone.categories.map((x: { id: number }) => x.id)).toEqual([a, c]);
    expect(item(1)!.categories).toEqual([c]);
    // Removed from the library in the meantime: it stays removed.
    store.removeFromLibrary(9);
    const back = await call("shelf-restore", { undo: gone.undo });
    expect(back.categories.map((x: { name: string }) => x.name)).toEqual(["Reading", "Dropped", "Later"]);
    expect(item(1)!.categories.sort()).toEqual([b, c]);
    expect(store.seriesCategories(9)).toEqual([]);
    expect((await call("shelf-restore", { undo: gone.undo })).status).toBe(404);
  });

  it("sets the shelves of several series, and leaves 18+ ones alone while locked", async () => {
    const { store, call, item } = await setup();
    const [a, b] = [store.createCategory("Reading"), store.createCategory("Dropped")];
    store.setSeriesCategories(1, [a]);
    const r = await call("shelves", { series: [{ mangaId: 1, shelves: [b] }, { mangaId: 2, shelves: [a, b] }, { mangaId: 9, shelves: [b] }] }, "PUT");
    expect(r).toMatchObject({ status: 200, done: [1, 2], failed: [9] });
    expect([item(1)!.categories, item(2)!.categories, item(9)!.categories]).toEqual([[b], [a, b], []]);
  });

  it("marks everything read from the saved lists, without asking a source, and says which it couldn't", async () => {
    const { store, call, item, asked } = await setup();
    store.saveProgress(2, { chapterId: 203, chapterNumber: 3, chapterName: "Chapter 3", pageIndex: 4, pageOffset: 0, finished: true });
    asked.length = 0;
    const r = await call("read", { ids: [1, 2, 4, 9, 77] });
    expect(r).toMatchObject({ status: 200, done: [1, 2], chapters: 9 });
    expect([...r.failed].sort((x: number, y: number) => x - y)).toEqual([4, 9, 77]);
    expect([item(1)!.unread, item(2)!.unread, item(3)!.unread]).toEqual([0, 0, 5]);
    expect(item(2)!.progress).toMatchObject({ chapterId: 205, chapterNumber: 5 });
    expect(asked).toEqual([]);
  });

  it("queues only chapters past your place, and none twice", async () => {
    const { app, store, call } = await setup();
    store.saveProgress(1, { chapterId: 103, chapterNumber: 3, chapterName: "Chapter 3", pageIndex: 0, pageOffset: 0, finished: true });
    expect(await call("download", { ids: [1, 2, 4] })).toMatchObject({ done: [1, 2], failed: [4], queued: 7 });
    expect(store.downloads(false, 1).map((d) => d.chapterNumber)).toEqual([4, 5]);
    await app.downloader.idle();
    store.setDownloadState(104, { status: "done" });
    // Failed ones go again; the finished one doesn't.
    expect((await call("download", { ids: [1] })).queued).toBe(1);
    await app.downloader.idle();
  });

  it("removes several and puts them back as they were, shelves included", async () => {
    const { store, call, item } = await setup();
    const shelf = store.createCategory("Reading");
    store.setSeriesCategories(1, [shelf]);
    store.setGenres(1, ["Action"]);
    const before = [item(1), item(2)];
    const r = await call("remove", { ids: [1, 2] });
    expect(r).toMatchObject({ done: [1, 2], failed: [] });
    expect(store.library().map((i) => i.mangaId).sort()).toEqual([3, 4]);
    expect((await call("restore", { undo: r.undo })).done).toEqual([1, 2]);
    expect([item(1), item(2)]).toEqual(before);
    expect((await call("restore", { undo: r.undo })).status).toBe(404);
  });

  it("refuses an empty or malformed pick", async () => {
    const { call } = await setup();
    for (const ids of [[], ["1"], undefined, [-1]]) expect((await call("remove", { ids })).status).toBe(400);
    expect((await call("shelves", { series: [{ mangaId: 1 }] }, "PUT")).status).toBe(400);
  });
});

describe("store.transaction", () => {
  it("keeps nothing when it fails halfway, and joins an outer one", () => {
    const store = new Store(":memory:");
    expect(() =>
      store.transaction(() => {
        store.transaction(() => store.createCategory("A"));
        throw new Error("stop");
      }),
    ).toThrow("stop");
    expect(store.categories()).toEqual([]);
    store.transaction(() => store.createCategory("B"));
    expect(store.categories().map((c) => c.name)).toEqual(["B"]);
  });
});
