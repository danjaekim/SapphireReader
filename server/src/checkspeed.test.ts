import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.js";
import { checkLibrary, SourceTurns } from "./checker.js";
import { loadConfig } from "./config.js";
import { Store } from "./store.js";

const config = loadConfig({ WEB_DIR: "./does-not-exist" });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Series 1 to 3 on source a, 4 to 6 on b. */
function library(adult: number[] = []) {
  const store = new Store(":memory:");
  for (let id = 1; id <= 6; id++) {
    store.addToLibrary({ mangaId: id, sourceId: id <= 3 ? "a" : "b", sourceName: "S", title: `Series ${id}`, adult: adult.includes(id) });
    store.setGenres(id, ["Action"]);
  }
  return store;
}

describe("checking the library", () => {
  afterEach(() => void vi.useRealTimers());

  it("asks different sources side by side, but each one a series at a time", async () => {
    const busy = { a: 0, b: 0 };
    let most = 0;
    const loadNumbers = async (id: number) => {
      const s = id <= 3 ? "a" : "b";
      busy[s]++;
      expect(busy[s]).toBe(1);
      most = Math.max(most, busy.a + busy.b);
      await wait(5);
      busy[s]--;
      return [1];
    };
    const done: number[] = [];
    const r = await checkLibrary({ config, store: library(), notify: null, pauseMs: 0, loadNumbers, onChecked: (i) => done.push(i.mangaId) });
    expect(r).toMatchObject({ checked: 6, failed: [] });
    expect(most).toBe(2);
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("pauses between one source's requests until it's hurried", async () => {
    vi.useFakeTimers();
    const turns = new SourceTurns(3000);
    const ran: string[] = [];
    const all = Promise.all(["a1", "b1", "a2", "a3"].map((x) => turns.run(x[0], async () => void ran.push(x))));
    await vi.advanceTimersByTimeAsync(2900);
    expect(ran).toEqual(["a1", "b1"]);
    await vi.advanceTimersByTimeAsync(200);
    expect(ran).toEqual(["a1", "b1", "a2"]);
    turns.hurry();
    await all; // no more time passes
    expect(ran).toEqual(["a1", "b1", "a2", "a3"]);
  });

  it("goes on with a source after one of its requests fails", async () => {
    const turns = new SourceTurns(0);
    const bad = turns.run("a", () => Promise.reject(new Error("down")));
    const good = turns.run("a", async () => "ok");
    await expect(bad).rejects.toThrow("down");
    expect(await good).toBe("ok");
  });
});

describe("Check for new chapters", () => {
  async function setup() {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const engine = (async (_url: string | URL | Request, init?: RequestInit) => {
      const { query, variables } = JSON.parse(String(init?.body));
      const json = (data: unknown) => new Response(JSON.stringify({ data }));
      if (!query.includes("fetchChapters(")) return json({ sources: { nodes: [] } });
      const id = variables.input.mangaId as number;
      if (id === 2) return new Response("no", { status: 500 });
      if (id === 5) await gate;
      return json({ fetchChapters: { chapters: [{ id: id * 10, name: "Chapter 1", chapterNumber: 1, uploadDate: "0", scanlator: null }] } });
    }) as unknown as typeof fetch;
    const app = await buildApp(config, { store: library([4]), fetchImpl: engine });
    const status = async () => (await app.inject({ url: "/api/library/check" })).json();
    return { app, release, status };
  }

  it("answers at once, then says how far it is, without counting 18+ series while locked", async () => {
    const { app, release, status } = await setup();
    const start = await app.inject({ method: "POST", url: "/api/library/check" });
    expect(start.statusCode).toBe(202);
    expect(start.json()).toEqual({ running: true, done: 0, total: 5, failed: 0 });
    // Source a (1 to 3) finishes while b still waits on series 5; 4 is 18+ and isn't told.
    await vi.waitFor(async () => expect(await status()).toEqual({ running: true, done: 3, total: 5, failed: 1 }));
    release();
    await vi.waitFor(async () => expect(await status()).toEqual({ running: false, done: 5, total: 5, failed: 1 }));
  });

  it("hurries a scheduled check that is pausing between series", async () => {
    const { app, release, status } = await setup();
    release();
    const scheduled = app.runCheck(60_000);
    await app.inject({ method: "POST", url: "/api/library/check" });
    await scheduled;
    expect(await status()).toMatchObject({ running: false, done: 5 });
  });

  it("still answers an older copy of the app in one go", async () => {
    const { app, release } = await setup();
    release();
    const r = (await app.inject({ method: "POST", url: "/api/library/refresh" })).json();
    expect(r.failed).toEqual([2]);
    expect(r.items).toHaveLength(5);
  });
});
