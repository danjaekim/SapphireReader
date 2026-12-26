import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Store } from "./store.js";

async function setup(numbers: number[]) {
  const asked: number[][] = [];
  const engine = (async (_url: string | URL | Request, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body));
    if (query.includes("chapters(filter")) {
      asked.push(variables.ids);
      return new Response(JSON.stringify({ data: { chapters: { nodes: variables.ids.map((id: number) => ({ id, pageCount: 20 })) } } }));
    }
    return new Response("?", { status: 500 });
  }) as unknown as typeof fetch;
  const store = new Store(":memory:");
  store.addToLibrary({ mangaId: 1, sourceId: "s", sourceName: "A", title: "One" });
  store.setChapterNumbers(1, numbers);
  const app = await buildApp(loadConfig({ WEB_DIR: "./does-not-exist" }), { store, fetchImpl: engine });
  const save = (more: object, chapterNumber = numbers[0]) =>
    app.inject({ method: "PUT", url: "/api/progress/1", payload: { chapterId: 11, chapterNumber, chapterName: "Chapter", pageIndex: 4, pageOffset: 0, ...more } });
  const pages = async () => (await app.inject({ url: "/api/library" })).json().items[0].pages;
  return { store, save, pages, asked };
}

describe("your place in a single-chapter series", () => {
  it.each([[[1]], [[-1]], [[0]], [[1, 1]]])("is told in pages (chapter numbers %j)", async (numbers) => {
    const { save, pages, asked } = await setup(numbers);
    expect(await pages()).toBeNull();
    await save({ pageCount: 24 });
    expect(await pages()).toEqual({ read: false, page: 5, of: 24 });
    // A save from a page still open on the older version doesn't lose the count.
    await save({ pageIndex: 8 });
    expect(await pages()).toEqual({ read: false, page: 9, of: 24 });
    await save({ pageIndex: 23, finished: true });
    expect((await pages()).read).toBe(true);
    expect(asked).toEqual([]);
  });

  it("gets the page count from the engine once for a place saved before it was kept", async () => {
    const { save, pages, asked } = await setup([1]);
    await save({});
    expect(await pages()).toEqual({ read: false, page: 5, of: 20 });
    expect(await pages()).toEqual({ read: false, page: 5, of: 20 });
    expect(asked).toEqual([[11]]);
  });

  it("stays in chapters for a series with several", async () => {
    for (const numbers of [[1, 2], [-1, -1]]) {
      const { save, pages } = await setup(numbers);
      await save({ pageCount: 24 });
      expect(await pages()).toBeNull();
    }
  });
});
