import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Connection = typeof import("../../web/src/connection.js");
const place = (chapter: number, finished = false) => ({ chapterId: chapter, chapterNumber: chapter, chapterName: `${chapter}`, pageIndex: 1, pageOffset: 0, finished });
const json = (status = 200) => new Response("{}", { status, headers: { "content-type": "application/json" } });
const proxy502 = () => new Response("bad gateway", { status: 502, headers: { "content-type": "text/plain" } });

let c: Connection;
let answer: (chapter: number, series: number) => Response | Promise<Response>;
let got: number[];

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  got = [];
  answer = () => json();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const res = await answer(JSON.parse(String(init.body)).chapterId, Number(url.split("/").pop()));
    if (res.ok) got.push(JSON.parse(String(init.body)).chapterId);
    return res;
  });
  c = await import("../../web/src/connection.js");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("reading progress that can't be sent", () => {
  it("keeps queued saves through a proxy error and sends them in order later", async () => {
    for (const n of [1, 2, 3]) c.queueProgress(7, place(n, true), "");
    answer = proxy502;
    await c.flushPending();
    expect(c.pendingCount()).toBe(3);
    answer = () => json();
    await c.flushPending();
    expect(got).toEqual([1, 2, 3]);
    expect(c.pendingCount()).toBe(0);
  });

  it("drops only what the server itself refuses, and one failing series doesn't hold up the others", async () => {
    c.queueProgress(1, place(1, true), "");
    c.queueProgress(2, place(2, true), "");
    c.queueProgress(3, place(3, true), "");
    answer = (_, series) => json(series === 1 ? 500 : series === 2 ? 400 : 200);
    await c.flushPending();
    expect(got).toEqual([3]);
    expect(c.pendingCount()).toBe(1);
  });

  it("queues a save that fails while online, and retries less and less often", async () => {
    let tries = 0;
    answer = () => (tries++, json(500));
    expect(await c.sendProgress(7, place(4), "")).toBe(true);
    expect(c.pendingPlace(7)?.chapterId).toBe(4);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(tries).toBeLessThan(20);
    answer = () => json();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(got).toEqual([4]);
    expect(c.pendingCount()).toBe(0);
  });

  it("a failed older save never lands on top of a newer place", async () => {
    let fail = (_: Response) => {};
    answer = (chapter) => (chapter === 5 ? new Promise<Response>((r) => (fail = r)) : json());
    const older = c.sendProgress(7, place(5, true), "");
    await c.sendProgress(7, place(6), "");
    fail(json(500));
    await older;
    answer = () => json();
    await c.flushPending();
    expect(got).toEqual([6, 5, 6]);
  });

  it("treats a proxy error as offline, but not Sapphire's own errors", async () => {
    answer = () => json(502);
    await c.apiFetch("/api/x", { body: "{}" });
    expect(c.isOffline()).toBe(false);
    answer = proxy502;
    await c.apiFetch("/api/x", { body: "{}" });
    expect(c.isOffline()).toBe(true);
  });
});
