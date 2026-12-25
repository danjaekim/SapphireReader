import { describe, expect, it, vi } from "vitest";
import { AnswerCache } from "./answers.js";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Store } from "./store.js";

const answer = (groups: unknown[], failed: unknown[] = []) => ({ groups, failed });

describe("remembered answers", () => {
  it("last five minutes, one minute when a site was missing, and not at all when empty or failed", async () => {
    vi.useFakeTimers();
    try {
      const cache = new AnswerCache();
      let asked = 0;
      const ask = (key: string, value: () => unknown) => cache.get([key], async () => (asked++, value() as ReturnType<typeof answer>));
      const times = async (key: string, value: () => unknown, waits: number[]) => {
        asked = 0;
        await ask(key, value).catch(() => undefined);
        for (const ms of waits) {
          await vi.advanceTimersByTimeAsync(ms);
          await ask(key, value).catch(() => undefined);
        }
        return asked;
      };
      expect(await times("full", () => answer([1]), [4 * 60_000])).toBe(1);
      expect(await times("full2", () => answer([1]), [6 * 60_000])).toBe(2);
      expect(await times("partial", () => answer([1], ["down"]), [30_000])).toBe(1);
      expect(await times("partial2", () => answer([1], ["down"]), [61_000])).toBe(2);
      expect(await times("empty", () => answer([]), [1])).toBe(2);
      const boom = () => {
        throw new Error("engine down");
      };
      expect(await times("error", boom, [1])).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aren't kept when something changed while the sites were being asked", async () => {
    const cache = new AnswerCache();
    const slow = cache.get(["k"], async () => (await new Promise((r) => setTimeout(r, 5)), answer(["old"])));
    cache.clear();
    await slow;
    expect((await cache.get(["k"], async () => answer(["new"]))).groups).toEqual(["new"]);
  });
});

describe("Discover and Search", () => {
  async function setup() {
    let trips = 0;
    const engine = (async (_u: string | URL | Request, init?: RequestInit) => {
      const { query, variables } = JSON.parse(String(init?.body));
      const json = (data: unknown) => new Response(JSON.stringify({ data }));
      if (/\bsources\s*\{/.test(query)) {
        return json({ sources: { nodes: [{ id: "1", name: "Plain", lang: "en", isNsfw: false }, { id: "2", name: "Spicy", lang: "en", isNsfw: true }] } });
      }
      if (query.includes("fetchSourceManga")) {
        trips++;
        const n = Number(variables.input.source) * 10;
        return json({ fetchSourceManga: { mangas: [{ id: n, title: `Story ${n}`, thumbnailUrl: null }, { id: n + 1, title: `Story ${n + 1}`, thumbnailUrl: null }] } });
      }
      return new Response("?", { status: 500 });
    }) as unknown as typeof fetch;
    const app = await buildApp(loadConfig({ WEB_DIR: "./does-not-exist" }), { store: new Store(":memory:"), fetchImpl: engine });
    const titles = async (url: string, cookie = "") => {
      const res = await app.inject({ url, headers: { cookie } });
      return (res.json().groups as { title: string }[]).map((g) => g.title).sort();
    };
    const asked = async (url: string, cookie = "") => {
      const before = trips;
      await titles(url, cookie);
      return trips - before;
    };
    return { app, titles, asked };
  }

  it("ask the sites once for the same list, and again for another one", async () => {
    const { asked } = await setup();
    expect(await asked("/api/discover?sort=latest")).toBe(1);
    expect(await asked("/api/discover?sort=latest&page=1")).toBe(0);
    expect(await asked("/api/discover?sort=latest&page=2")).toBe(1);
    expect(await asked("/api/search?q=story")).toBe(1);
    expect(await asked("/api/search?q=story")).toBe(0);
    expect(await asked("/api/search?q=story&source=1")).toBe(1);
  });

  it("apply an 18+ mark at once, and never show an unlocked answer once locked", async () => {
    const { app, titles } = await setup();
    expect(await titles("/api/search?q=story")).toEqual(["Story 10", "Story 11"]);
    await app.inject({ method: "PUT", url: "/api/adult-marks", payload: { titles: ["Story 10"], mark: true } });
    expect(await titles("/api/search?q=story")).toEqual(["Story 11"]);

    const pin = await app.inject({ method: "POST", url: "/api/adult/pin", payload: { pin: "2468" } });
    const open = await app.inject({ method: "POST", url: "/api/adult/unlock", payload: { pin: "2468" } });
    const cookie = String(open.headers["set-cookie"] ?? pin.headers["set-cookie"]).split(";")[0];
    expect(await titles("/api/search?q=story", cookie)).toEqual(["Story 10", "Story 11", "Story 20", "Story 21"]);
    expect(await titles("/api/search?q=story")).toEqual(["Story 11"]);
    expect((await app.inject({ url: "/api/discover?adult=1" })).statusCode).toBe(403);
  });
});
