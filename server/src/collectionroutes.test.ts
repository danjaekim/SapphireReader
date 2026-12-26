import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Store } from "./store.js";

const config = loadConfig({ WEB_DIR: "./does-not-exist" });
const by = "[Shiokaze (Minato Ren)]";
const WORKS: Record<number, string> = {
  1: `${by} Natsu no Umi | Summer Sea [English]`,
  2: `${by} Natsu no Umi 2 | Summer Sea 2 [English]`,
  3: `${by} Natsu no Umi 3 [English]`,
  4: `${by} Natsu no Umi 2 | Summer Sea 2 [English] [Decensored]`,
  5: `${by} Natsu no Umi 1-2 [English]`,
  6: `${by} Night Harbor [English]`,
  7: "[Other (Someone)] Natsu no Umi 4 [English]",
};
/** One 18+ gallery source and an ordinary one; `down` makes every search fail. */
function engine(state: { down?: boolean; works?: Record<number, string>; searches: string[] }): typeof fetch {
  return (async (_url: string, init?: RequestInit) => {
    const { query: q, variables: v } = JSON.parse(String(init?.body));
    const json = (data: unknown) => new Response(JSON.stringify({ data }));
    const works = state.works ?? WORKS;
    if (q.includes("fetchSourceManga")) {
      if (state.down) return new Response("no", { status: 500 });
      state.searches.push(`${v.input.source}:${v.input.query}`);
      const words = String(v.input.query).toLowerCase();
      const list = v.input.source === "3" ? Object.entries(works).filter(([, t]) => t.toLowerCase().includes(words)) : [];
      return json({ fetchSourceManga: { mangas: list.map(([id, title]) => ({ id: Number(id), title, thumbnailUrl: null })) } });
    }
    if (q.includes("sources")) return json({ sources: { nodes: [{ id: "1", name: "Asura", lang: "en", isNsfw: false }, { id: "3", name: "Gallery", lang: "en", isNsfw: true }] } });
    const id = Number(v?.id ?? v?.input?.mangaId ?? v?.input?.id ?? v?.mangaId);
    if (q.includes("hapters")) {
      const chapters = [{ id: id * 100, name: "Chapter", chapterNumber: 1, uploadDate: "0", scanlator: null }];
      return json({ fetchChapters: { chapters }, chapters: { nodes: chapters }, manga: { chapters: { nodes: chapters } } });
    }
    const manga = { id, sourceId: id === 50 ? "1" : "3", title: id === 50 ? "Plain Series 2" : works[id], thumbnailUrl: null, author: null, artist: null, description: "Artists: Minato Ren\nGroups: Shiokaze\nPages: 20", genre: [], status: "COMPLETED", initialized: true };
    return json({ manga, fetchManga: { manga } });
  }) as unknown as typeof fetch;
}

async function start(state: Parameters<typeof engine>[0] = { searches: [] }) {
  const store = new Store(":memory:");
  const app = await buildApp(config, { fetchImpl: engine(state), store });
  const cookie = String((await app.inject({ method: "POST", url: "/api/adult/pin", payload: { pin: "4321" } })).headers["set-cookie"]).split(";")[0];
  const call = async (method: "GET" | "PUT" | "POST", url: string, payload?: object) => (await app.inject({ method, url, headers: { cookie }, payload })).json();
  return { app, store, state, call };
}
type Entry = { mangaId: number; ids: number[]; label: string; read: boolean; copies: number; kind: string };
const shape = (c: { entries: Entry[] }) => c.entries.map((e) => [e.label, ...e.ids]);

describe("collections", () => {
  it("finds the parts of a series on its own, saves them, and doesn't search again", async () => {
    const { call, state } = await start();
    const { collection: c } = await call("GET", "/api/manga/2/collection");
    expect(c.name).toBe("Summer Sea");
    expect(shape(c)).toEqual([["1", 1], ["2", 2, 4], ["3", 3], ["1–2", 5]]);
    expect(c.entries[c.current].ids).toContain(2);
    expect(c.entries[c.next].label).toBe("3");
    const asked = state.searches.length;
    // Another part knows it's in the same one, at once.
    const other = (await call("GET", "/api/manga/3/collection")).collection;
    expect(other.id).toBe(c.id);
    expect(other.next).toBeNull();
    expect(state.searches).toHaveLength(asked);
  });

  it("shares the makers' search with Similar's Same group row, and leaves the collection's entries out of it", async () => {
    const { call, state } = await start();
    await Promise.all([call("GET", "/api/manga/2/collection"), call("GET", "/api/manga/2/similar")]);
    expect(state.searches.filter((s) => s === "3:Shiokaze")).toHaveLength(1);
    const rows = (await call("GET", "/api/manga/2/similar")).facetRows as { groups: { hits: { mangaId: number }[] }[] }[];
    expect(rows.flatMap((r) => r.groups.flatMap((g) => g.hits.map((h) => h.mangaId)))).not.toContain(3);
  });

  it("counts parts as read, also through a compilation or another upload", async () => {
    const { call, store } = await start();
    await call("GET", "/api/manga/2/collection");
    store.setChaptersRead(4, [400], true);
    let c = (await call("GET", "/api/manga/3/collection")).collection;
    expect(c.entries.map((e: Entry) => e.read)).toEqual([false, true, false, false]);
    store.setChaptersRead(5, [500], true);
    c = (await call("GET", "/api/manga/3/collection")).collection;
    expect(c.entries.map((e: Entry) => e.read)).toEqual([true, true, false, true]);
  });

  it("keeps your edits when it looks again, and new parts slot in", async () => {
    const { call, store, state } = await start();
    const c = (await call("GET", "/api/manga/1/collection")).collection;
    const saved = (await call("PUT", `/api/collections/${c.id}`, {
      name: "My name",
      entries: [{ ids: [2, 4], label: "2" }, { ids: [1], label: "1" }, { ids: [6], label: "Extra", title: WORKS[6], sourceId: "3", sourceName: "Gallery" }, { ids: [5], label: "1-2" }],
      removed: [3],
    })).collection;
    expect(shape(saved)).toEqual([["2", 2, 4], ["1", 1], ["Extra", 6], ["1-2", 5]]);
    expect(saved.removed.map((r: { mangaId: number }) => r.mangaId)).toEqual([3]);

    state.works = { ...WORKS, 8: `${by} Natsu no Umi 5 [English]` };
    store.setCollectionCheck([1], 0);
    const later = Date.now() + 11 * 60 * 1000;
    const now = Date.now;
    Date.now = () => later;
    try {
      await call("GET", "/api/manga/1/collection");
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      Date.now = now;
    }
    const again = (await call("GET", "/api/manga/1/collection")).collection;
    expect(again.name).toBe("My name");
    expect(shape(again)).toEqual([["2", 2, 4], ["1", 1], ["5", 8], ["Extra", 6], ["1-2", 5]]);
    // The one taken out doesn't rejoin when it's opened.
    expect((await call("GET", "/api/manga/3/collection")).collection).toBeNull();

    const reset = (await call("POST", `/api/collections/${c.id}/reset`)).collection;
    expect(reset.edited).toBe(false);
    expect(shape(reset).map((e) => e[0])).toEqual(["1", "2", "3", "5", "1–2"]);
  });

  it("keeps everything when a reset finds no source answering", async () => {
    const { call, state } = await start();
    const c = (await call("GET", "/api/manga/1/collection")).collection;
    await call("PUT", `/api/collections/${c.id}`, { name: "Mine", entries: [{ ids: [1], label: "1" }, { ids: [2], label: "2" }], removed: [3, 4, 5] });
    state.down = true;
    const later = Date.now() + 11 * 60 * 1000;
    const now = Date.now;
    Date.now = () => later;
    try {
      expect((await call("POST", `/api/collections/${c.id}/reset`)).error).toMatch(/Nothing was changed/);
    } finally {
      Date.now = now;
    }
    const after = (await call("GET", `/api/collections/${c.id}`)).collection;
    expect(after.name).toBe("Mine");
    expect(after.removed).toHaveLength(3);
  });

  it("can be started by hand, with the makers' other works to pick from", async () => {
    const { call } = await start();
    expect((await call("GET", "/api/manga/6/collection")).collection).toBeNull();
    const { id } = await call("POST", "/api/manga/6/collection");
    const more = await call("GET", `/api/collections/${id}/more`);
    expect(more.items.map((i: { mangaId: number }) => i.mangaId)).toEqual(expect.arrayContaining([1, 2, 3, 5]));
    expect(more.items.map((i: { mangaId: number }) => i.mangaId)).not.toContain(6);
    // Only one entry so far: nothing to show on the series page yet.
    expect((await call("GET", "/api/manga/6/collection")).collection).toBeNull();
  });

  it("leaves ordinary series alone, and gives nothing away while 18+ is locked", async () => {
    const { app, call, state } = await start();
    expect((await call("GET", "/api/manga/50/collection")).collection).toBeNull();
    expect(state.searches).toHaveLength(0);
    expect((await call("POST", "/api/manga/50/collection")).error).toMatch(/18\+/);
    const { id } = (await call("GET", "/api/manga/1/collection")).collection;
    for (const [method, url] of [["GET", "/api/manga/1/collection"], ["GET", `/api/collections/${id}`], ["GET", `/api/collections/${id}/more`], ["POST", `/api/collections/${id}/reset`]] as const) {
      const res = await app.inject({ method, url });
      expect(res.body, url).not.toMatch(/Natsu|Summer/);
      if (url.includes("collections")) expect(res.statusCode).toBe(403);
    }
  });
});
