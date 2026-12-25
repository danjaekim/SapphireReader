import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Store } from "./store.js";
import { fakeEngine } from "./test-engine.js";

const config = loadConfig({ WEB_DIR: "./does-not-exist" });
const SECRET = "Zzsecret Lair";

/**
 * With 18+ mode off, nothing of an 18+ series may come back from any listing route: seed one 18+ series into
 * every place that remembers series, then read each page's data while locked and look for its title.
 */
describe("18+ leaks while locked", () => {
  async function seeded() {
    const store = new Store(":memory:");
    const app = await buildApp(config, { fetchImpl: fakeEngine(), store });
    const id = 777;
    store.addToLibrary({ mangaId: id, sourceId: "9", sourceName: "ToonGod", title: SECRET, adult: true });
    store.recordSeriesMeta(id, SECRET, "ToonGod", true);
    store.setChapterNumbers(id, [1, 2, 3]);
    store.saveProgress(id, { chapterId: 7701, chapterNumber: 1, chapterName: "Chapter 1", pageIndex: 0, pageOffset: 0, finished: true });
    store.setLiked(id, SECRET, true, true);
    store.setLiked(778, `${SECRET} Two`, true, true);
    store.queueDownloads({ mangaId: id, title: SECRET, sourceName: "ToonGod", adult: true }, [{ id: 7702, name: "Chapter 2", number: 2 }]);
    store.addUpdate({ mangaId: id, title: SECRET, sourceName: "ToonGod", adult: true, latestNumber: 3, newCount: 1, caughtUp: true });
    store.offerSwitch({ mangaId: id, toMangaId: 779, toSourceId: "9", toSourceName: "ToonGod", toLatest: 9, fromLatest: 3 });
    store.markNotInterested(780, `${SECRET} Three`, true, true);
    const cat = store.createCategory("Shelf");
    store.setSeriesCategories(id, [cat]);
    return { app, store };
  }

  const ROUTES = [
    "/api/library",
    "/api/home",
    "/api/updates",
    "/api/history",
    "/api/likes",
    "/api/downloads",
    "/api/categories",
    "/api/switch-offers",
    "/api/merge-suggestions",
    "/api/status",
    "/api/search?q=zzsecret",
    "/api/search?q=lair",
    "/api/sources",
    "/api/settings/favorite-tags",
    "/api/settings/hidden-tags",
    "/api/trackers",
  ];

  it("keeps an 18+ series out of every listing", async () => {
    const { app } = await seeded();
    const leaks: string[] = [];
    for (const url of ROUTES) {
      const res = await app.inject({ url });
      if (/zzsecret/i.test(res.body)) leaks.push(`${url} (${res.statusCode})`);
    }
    expect(leaks).toEqual([]);
  });

  it("counts of series and downloads don't include 18+ ones", async () => {
    const { app } = await seeded();
    const lib = (await app.inject({ url: "/api/library" })).json().items;
    expect(lib).toHaveLength(0);
    const cats = (await app.inject({ url: "/api/categories" })).json().categories as { count: number }[];
    expect(cats.every((c) => c.count === 0)).toBe(true);
    const dl = (await app.inject({ url: "/api/downloads" })).json();
    expect(dl.items).toHaveLength(0);
    expect(dl.queue).toBeNull();
  });

  it("leaves 18+ series out of the Updates tab number", async () => {
    const { app, store } = await seeded();
    const count = async () => (await app.inject({ url: "/api/updates/count" })).json().count;
    const rows = async () => (await app.inject({ url: "/api/updates" })).json().items.length;
    expect(await count()).toBe(0);
    store.addToLibrary({ mangaId: 800, sourceId: "1", sourceName: "Asura", title: "Plain One" });
    store.addUpdate({ mangaId: 800, title: "Plain One", sourceName: "Asura", adult: false, latestNumber: 3, newCount: 1, caughtUp: true });
    expect(await count()).toBe(1);
    expect(await rows()).toBe(1);
  });

  it("refuses the 18+ recommendation and Discover routes", async () => {
    const { app } = await seeded();
    for (const url of ["/api/for-you?adult=1", "/api/for-you/deep?adult=1", "/api/for-you/also-liked?adult=1", "/api/discover?adult=1"]) {
      expect((await app.inject({ url })).statusCode, url).toBe(403);
    }
  });

  it("blocks a known 18+ series' own page, cover, pages and chapter list by id", async () => {
    const { app, store } = await seeded();
    store.setChapterNumbers(777, [1, 2]);
    for (const url of ["/api/manga/777", "/api/manga/777/saved", "/api/manga/777/thumbnail", "/api/manga/777/downloads", "/api/manga/777/similar", "/api/manga/777/alternatives", "/api/read/777/1/0", "/api/chapters/7702/pages", "/api/dl/7702/0"]) {
      expect((await app.inject({ url })).statusCode, url).toBe(403);
    }
  });

  it("judges a series seen for the first time by its title mark or source, once it's loaded", async () => {
    const { app, store } = await seeded();
    // Nano Machine (id 10) is on an ordinary source and unknown to the app; marking the title 18+ hides it too.
    store.setAdultMark("Nano Machine", true);
    const locked = await app.inject({ url: "/api/manga/10" });
    expect(locked.statusCode).toBe(403);
    expect(locked.body).not.toMatch(/Nano Machine/);
    expect((await app.inject({ url: "/api/manga/10/saved" })).statusCode).toBe(403);
  });

  it("shows them again once 18+ mode is unlocked", async () => {
    const { app } = await seeded();
    const cookie = String((await app.inject({ method: "POST", url: "/api/adult/pin", payload: { pin: "4321" } })).headers["set-cookie"]).split(";")[0];
    expect((await app.inject({ url: "/api/library", headers: { cookie } })).json().items).toHaveLength(1);
    expect((await app.inject({ url: "/api/manga/777/downloads", headers: { cookie } })).statusCode).toBe(200);
  });

  it("hides titles you marked 18+ from search, browse and Discover even on an ordinary source", async () => {
    const { app, store } = await seeded();
    store.setAdultMark("Nano Machine", true);
    for (const url of ["/api/search?q=nano", "/api/browse?genres=Action", "/api/discover", "/api/manga/10/alternatives"]) {
      const res = await app.inject({ url });
      expect(res.body, url).not.toMatch(/Nano Machine/);
    }
  });

  it("keeps 18+ source names out of Search and Discover answers", async () => {
    const { app } = await seeded();
    for (const url of ["/api/search?q=nano", "/api/browse?genres=Action", "/api/discover", "/api/sources/genres"]) {
      expect((await app.inject({ url })).body, url).not.toMatch(/ToonGod/);
    }
  });
});
