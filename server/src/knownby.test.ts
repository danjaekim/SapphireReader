import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Store } from "./store.js";
import { fakeEngine } from "./test-engine.js";

const row = (id: number, sourceId: string, title: string, more: object = {}) => ({ id, sourceId, title, thumbnailUrl: null, author: "Kaede", artist: null, description: null, ...more });

/** The usual fake engine, which also knows these series' authors. */
async function setup(credited: object[], described: object[] = []) {
  const base = fakeEngine();
  const store = new Store(":memory:");
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) =>
    String(init?.body ?? "").includes("credited: mangas(")
      ? new Response(JSON.stringify({ data: { credited: { nodes: credited }, described: { nodes: described } } }))
      : base(url as string, init)) as typeof fetch;
  const app = await buildApp(loadConfig({ WEB_DIR: "./does-not-exist" }), { fetchImpl, store });
  const set = await app.inject({ method: "POST", url: "/api/adult/pin", payload: { pin: "4321" } });
  const cookie = String(set.headers["set-cookie"]).split(";")[0];
  const titles = async (q: string, headers: Record<string, string> = {}) =>
    (await app.inject({ url: `/api/search?q=${q}`, headers })).json().groups.map((g: { title: string }) => g.title);
  return { app, store, cookie, titles };
}

describe("searching for an author", () => {
  it("adds series known to be by them that the sites' own search missed", async () => {
    const { titles } = await setup([row(77, "1", 'The "Umbrella"'), row(78, "1", "Someone Else's", { author: "Kaedehara" }), row(79, "1", "Shared Work", { author: "Mori, Kaede" })]);
    expect(await titles("kaede")).toEqual(["Nano Machine", 'The "Umbrella"', "Shared Work"]);
  });

  it("reads artists and groups out of the description too, but not other mentions", async () => {
    const { titles } = await setup([], [row(77, "1", "By The Circle", { author: null, description: "Groups: Kaede\nPages: 8" }), row(78, "1", "Only Mentioned", { author: null, description: "A girl called Kaede." })]);
    expect(await titles("kaede")).toEqual(["Nano Machine", "By The Circle"]);
  });

  it("keeps 18+ ones out while locked, unless marked not 18+", async () => {
    const { titles, cookie, store } = await setup([row(77, "3", "Adult One"), row(78, "3", "Marked Safe"), row(79, "4", "Not In English")]);
    expect(await titles("kaede")).toEqual(["Nano Machine"]);
    store.setAdultMark("Marked Safe", false, () => true);
    expect(await titles("kaede")).toEqual(["Nano Machine", "Marked Safe"]);
    expect(await titles("kaede", { cookie })).toEqual(["Nano Machine", "Adult One", "Marked Safe"]);
  });

  it("joins a listing onto a result with the same name, once", async () => {
    const { app } = await setup([row(10, "1", "Nano Machine"), row(11, "1", "Nano Machine")]);
    for (let i = 0; i < 2; i++) {
      const groups = (await app.inject({ url: "/api/search?q=kaede" })).json().groups;
      expect(groups).toHaveLength(1);
      expect(groups[0].hits.map((h: { mangaId: number }) => h.mangaId)).toEqual([10, 20, 11]);
    }
  });
});
