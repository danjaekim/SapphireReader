import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { RecentMap } from "./recent.js";
import { Store } from "./store.js";

describe("Home and Updates rows", () => {
  it("ask the engine for a series' chapters once, and follow a newer list from the source", async () => {
    let count = 3;
    let stored = 0;
    const list = () => Array.from({ length: count }, (_, i) => ({ id: 100 + i + 1, name: `Chapter ${i + 1}`, chapterNumber: i + 1, uploadDate: "0", scanlator: null }));
    const engine = (async (_url: string | URL | Request, init?: RequestInit) => {
      const q = JSON.parse(String(init?.body)).query as string;
      const json = (data: unknown) => new Response(JSON.stringify({ data }));
      if (q.includes("fetchChapters(")) return json({ fetchChapters: { chapters: list() } });
      if (q.includes("chapters(condition")) {
        stored++;
        return json({ chapters: { nodes: list() } });
      }
      return json({ sources: { nodes: [] } });
    }) as unknown as typeof fetch;
    const store = new Store(":memory:");
    store.addToLibrary({ mangaId: 1, sourceId: "s", sourceName: "A", title: "One" });
    store.setGenres(1, ["Action"]);
    store.setChapterNumbers(1, [1, 2, 3]);
    store.saveProgress(1, { chapterId: 102, chapterNumber: 2, chapterName: "2", pageIndex: 0, pageOffset: 0, finished: true });
    store.addUpdate({ mangaId: 1, title: "One", sourceName: "A", adult: false, latestNumber: 3, newCount: 1, caughtUp: true });
    const app = await buildApp(loadConfig({ WEB_DIR: "./does-not-exist" }), { store, fetchImpl: engine });
    const open = async (url: string, key: string) => (await app.inject({ url })).json()[key][0]?.openChapterId;
    expect(await open("/api/home", "newChapters")).toBe(103);
    expect(await open("/api/updates", "items")).toBe(103);
    expect(stored).toBe(1);

    // Reading on needs no new list; a check that finds chapter 4 replaces it.
    store.setChaptersRead(1, [103], true);
    store.recordReadNumbers(1, [3], true);
    count = 4;
    await app.runCheck(0);
    expect(await open("/api/updates", "items")).toBe(104);
    expect(stored).toBe(1);
  });
});

describe("RecentMap", () => {
  it("drops what was used longest ago", () => {
    const m = new RecentMap<string, number>(2);
    m.set("a", 1).set("b", 2);
    m.get("a");
    m.set("c", 3);
    expect([...m.keys()]).toEqual(["a", "c"]);
  });
});
