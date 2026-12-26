import { describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import type { SearchResult } from "./search.js";
import { Store } from "./store.js";

vi.mock("react", () => ({}));
const { mergeLate } = await import("../../web/src/usePaged.js");

/** Sources 1 (quick, 3 pages), 2 (one page), 3 (slow until let go), 4 (down) and 9 (18+). */
async function setup() {
  const asked: string[] = [];
  const covers: string[] = [];
  let letGo = () => undefined as void;
  const slow = new Promise<void>((r) => (letGo = r));
  const engine = (async (url: string | URL | Request, init?: RequestInit) => {
    const cover = /manga\/(\d+)\/thumbnail/.exec(String(url));
    if (cover) {
      covers.push(cover[1]);
      return new Response(new Uint8Array([1]), { headers: { "content-type": "image/png" } });
    }
    const { query, variables } = JSON.parse(String(init?.body));
    const json = (data: unknown) => new Response(JSON.stringify({ data }));
    if (/\bsources\s*\{/.test(query)) {
      return json({ sources: { nodes: ["1", "2", "3", "4", "9"].map((id) => ({ id, name: `Site ${id}`, lang: "en", isNsfw: id === "9" })) } });
    }
    if (query.includes("fetchSourceManga")) {
      const { source, page } = variables.input;
      asked.push(`${source}:${page}`);
      if (source === "3") await slow;
      if (source === "4") return new Response("down", { status: 500 });
      const last = source === "1" ? 3 : 1;
      const mangas = Array.from({ length: 14 }, (_, i) => ({ id: Number(source) * 1000 + page * 100 + i, title: `Hero ${source} ${page} ${i}`, thumbnailUrl: "/x" }));
      return json({ fetchSourceManga: { mangas: page > last ? [] : mangas, hasNextPage: page < last } });
    }
    return new Response("?", { status: 500 });
  }) as unknown as typeof fetch;
  const app = await buildApp(loadConfig({ WEB_DIR: "./does-not-exist" }), { store: new Store(":memory:"), fetchImpl: engine });
  const get = async (url: string) => (await app.inject({ url })).json() as SearchResult;
  const sites = (r: SearchResult) => [...new Set(r.groups.flatMap((g) => g.hits.map((h) => h.sourceId)))].sort();
  return { get, sites, asked, covers, letGo };
}

describe.each(["/api/search?q=hero", "/api/discover?sort=latest"])("%s with a slow source", (url) => {
  it("shows the quick ones first and the rest with full=1, asking each source once", async () => {
    const { get, sites, asked, covers, letGo } = await setup();
    const first = await get(url);
    expect(first).toMatchObject({ partial: true, waiting: 1 });
    expect(sites(first)).toEqual(["1", "2"]);
    expect(covers).toContain("1100");
    const rest = get(`${url}&full=1`);
    letGo();
    const full = await rest;
    expect(full.partial).toBeUndefined();
    expect(sites(full)).toEqual(["1", "2", "3"]);
    // Asked again, the whole answer is ready.
    expect((await get(url)).partial).toBeUndefined();
    expect(asked.sort()).toEqual(["1:1", "2:1", "3:1", "4:1"]);
  });

  it("doesn't ask sources that failed or ran out for later pages, and says when nobody has more", async () => {
    const { get, asked, letGo } = await setup();
    letGo();
    expect((await get(url)).more).toBeUndefined();
    expect((await get(`${url}&page=2`)).more).toBeUndefined();
    expect((await get(`${url}&page=3`)).more).toBe(false);
    expect(asked.filter((a) => !a.endsWith(":1"))).toEqual(["1:2", "1:3"]);
  });
});

describe("mergeLate", () => {
  const list = (...keys: string[]): SearchResult => ({
    groups: keys.map((key, i) => ({ key, title: key, hits: [{ mangaId: i, sourceId: "1", sourceName: "S", title: key, thumbnailUrl: null }] })) as SearchResult["groups"],
    failed: [],
    searched: 1,
  });
  const keys = (r: { groups: { key: string }[] }) => r.groups.map((g) => g.key).join("");

  it("puts late series next to their neighbours, but never above what's on screen", () => {
    expect(keys(mergeLate(list("a", "b", "c", "d"), list("x", "a", "y", "b", "c", "z", "d"), "b"))).toBe("abxyczd");
    expect(keys(mergeLate(list("a", "b"), list("x", "a", "b"), null))).toBe("xab");
  });

  it("adds late sources to series already shown", () => {
    const late = list("a");
    late.groups[0].hits[0].mangaId = 7;
    expect(mergeLate(list("a"), late, "a").groups[0].hits.map((h) => h.mangaId)).toEqual([0, 7]);
  });
});
