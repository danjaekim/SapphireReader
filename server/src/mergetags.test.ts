import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { setTitleAliases } from "./search.js";
import { Store } from "./store.js";
import { fakeEngine } from "./test-engine.js";

const LISTINGS: Record<number, object> = {
  10: { id: 10, sourceId: "1", title: "Nano Machine", genre: ["Action"], description: "A story." },
  20: { id: 20, sourceId: "2", title: "Nano Machine Uncut", genre: ["Murim", "Revenge"], description: "Another story." },
  30: { id: 30, sourceId: "1", title: "Machine Nano", genre: [], description: null },
};

async function setup() {
  const base = fakeEngine();
  const store = new Store(":memory:");
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    return body.query?.includes("manga(id")
      ? new Response(JSON.stringify({ data: { manga: { author: null, artist: null, thumbnailUrl: null, status: "ONGOING", ...LISTINGS[body.variables.id] } } }))
      : base(url as string, init);
  }) as typeof fetch;
  const app = await buildApp(loadConfig({ WEB_DIR: "./does-not-exist" }), { fetchImpl, store });
  await app.inject({ method: "PUT", url: "/api/library/10", payload: { sourceId: "1", sourceName: "Asura Scans", title: "Nano Machine" } });
  for (const [mangaId, title] of [[20, "Nano Machine Uncut"], [30, "Machine Nano"]]) await app.inject({ method: "POST", url: "/api/manga/10/merge", payload: { title, mangaId } });
  const choose = (tags: string | null) => app.inject({ method: "PUT", url: "/api/manga/10/merge/display", payload: { tags } });
  const page = async () => (await app.inject({ url: "/api/manga/10" })).json();
  const inLibrary = async () => (await app.inject({ url: "/api/library" })).json().items[0].genres;
  return { app, store, choose, page, inLibrary };
}

describe("tags of a merged series", () => {
  it("come from the chosen listing on the page, in the Library and for For you, and can go back", async () => {
    try {
      const { store, choose, page, inLibrary } = await setup();
      expect((await page()).manga.genre).toEqual(["Action"]);
      expect((await choose("nano machine uncut")).json()).toMatchObject({ genre: ["Murim", "Revenge"] });
      const d = await page();
      expect(d.manga).toMatchObject({ genre: ["Murim", "Revenge"], description: "A story." });
      expect(d.mergedWith.map((m: { shows: { tags: boolean } }) => m.shows.tags)).toEqual([false, true, false]);
      expect(await inLibrary()).toEqual(["Murim", "Revenge"]);
      expect(store.likedSeries()[0].tags).toEqual(["Murim", "Revenge"]);
      expect((await choose(null)).json().genre).toEqual(["Action"]);
      expect(await inLibrary()).toEqual(["Action"]);
    } finally {
      setTitleAliases(new Map());
    }
  });

  it("refuses a listing without tags, and resets when the chosen one is unmerged", async () => {
    try {
      const { app, choose, page } = await setup();
      expect((await choose("machine nano")).statusCode).toBe(400);
      await choose("nano machine uncut");
      await app.inject({ method: "DELETE", url: `/api/manga/10/merge/${encodeURIComponent("nano machine uncut")}` });
      expect((await page()).manga.genre).toEqual(["Action"]);
    } finally {
      setTitleAliases(new Map());
    }
  });
});
