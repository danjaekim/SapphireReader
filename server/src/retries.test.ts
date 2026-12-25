import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Store } from "./store.js";
import { fakeEngine } from "./test-engine.js";

/** An engine whose pages answer whatever `page` says, counting the requests. */
async function setup(page: (n: number) => Response) {
  const dataDir = mkdtempSync(join(tmpdir(), "sapphire-retry-"));
  const store = new Store(":memory:");
  const base = fakeEngine();
  const asked = { pages: 0, lists: 0 };
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("/page/")) return page(asked.pages++);
    const body = String(init?.body ?? "");
    if (body.includes("fetchChapterPages")) {
      asked.lists++;
      return new Response(JSON.stringify({ data: { fetchChapterPages: { pages: ["/api/v1/manga/10/chapter/2/page/0"] } } }));
    }
    return base(url as string, init);
  }) as typeof fetch;
  const app = await buildApp(loadConfig({ WEB_DIR: "./does-not-exist", DATA_DIR: dataDir }), { fetchImpl, store });
  app.downloader.waits = { pageMs: [1, 1], chapterMs: [60_000, 600_000], sourceMs: [900_000] };
  const queue = (...ids: number[]) =>
    app.inject({
      method: "POST",
      url: "/api/downloads",
      payload: { mangaId: 10, title: "Nano Machine", sourceId: "1", sourceName: "Asura Scans", chapters: ids.map((id) => ({ id, name: `Chapter ${id}`, number: id })) },
    });
  return { app, store, asked, queue, dataDir };
}
const ok = () => new Response(new Uint8Array([9, 9]), { headers: { "content-type": "image/webp" } });
const bad = (status = 500) => new Response("no", { status });
const minutesAway = (at: string | null) => Math.round((Date.parse(at!) - Date.now()) / 60_000);

describe("download retries", () => {
  it("tries a failed page again, with a fresh page list, and saves the chapter", async () => {
    const { app, store, asked, queue } = await setup((n) => (n < 2 ? bad() : ok()));
    await queue(501);
    await app.downloader.idle();
    expect(store.getDownload(501)).toMatchObject({ status: "done", pages: 1, attempts: 0 });
    expect(asked).toEqual({ pages: 3, lists: 2 });
  });

  it("doesn't save an error page as a picture", async () => {
    const { app, store, queue } = await setup(() => new Response("<html>", { headers: { "content-type": "text/html" } }));
    await queue(501);
    await app.downloader.idle();
    expect(store.getDownload(501)?.error).toContain("wasn't an image");
  });

  it("rests a chapter longer each time, then leaves it failed", async () => {
    const { app, store, queue, dataDir } = await setup(() => bad());
    await queue(501);
    await app.downloader.idle();
    expect(store.getDownload(501)).toMatchObject({ status: "queued", attempts: 1, error: "page 1 answered 500" });
    expect(minutesAway(store.getDownload(501)!.retryAt)).toBe(1);
    expect(readdirSync(join(dataDir, "downloads", "10"))).not.toContain("501");
    // It isn't "in the queue" while it rests, and nothing is asked of the source.
    const view = (await app.inject({ url: "/api/downloads" })).json();
    expect(view.queue).toBeNull();
    expect(view.items[0].retryAt).toBeTruthy();

    store.restDownload(501, new Date(0));
    app.downloader.kick();
    await app.downloader.idle();
    expect(store.getDownload(501)).toMatchObject({ status: "queued", attempts: 2 });
    expect(minutesAway(store.getDownload(501)!.retryAt)).toBe(10);
    store.restDownload(501, new Date(0));
    app.downloader.kick();
    await app.downloader.idle();
    expect(store.getDownload(501)).toMatchObject({ status: "failed", retryAt: null });
  });

  it("doesn't press a source that refused a page", async () => {
    const { app, asked, queue } = await setup(() => bad(403));
    await queue(501);
    await app.downloader.idle();
    expect(asked.pages).toBe(1);
  });

  it("rests a source after three chapters fail in a row, and gives up on it in the end", async () => {
    const { app, store, asked, queue } = await setup(() => bad(403));
    await queue(501, 502, 503, 504, 505);
    await app.downloader.idle();
    expect(asked.pages).toBe(3);
    expect(store.getDownload(505)).toMatchObject({ status: "queued", attempts: 0 });
    expect(minutesAway(store.getDownload(505)!.retryAt)).toBe(15);

    // Time passes; the next try fails as well.
    const later = Date.now() + 16 * 60_000;
    const real = Date.now;
    Date.now = () => later;
    try {
      store.restDownload(505, new Date(0));
      app.downloader.kick();
      await app.downloader.idle();
    } finally {
      Date.now = real;
    }
    expect(asked.pages).toBe(4);
    expect([501, 502, 503, 504, 505].map((id) => store.getDownload(id)!.status)).toEqual(Array(5).fill("failed"));
  });

  it("Retry goes straight away, even while the source rests", async () => {
    let up = false;
    const { app, store, queue } = await setup(() => (up ? ok() : bad(403)));
    await queue(501, 502, 503, 504);
    await app.downloader.idle();
    up = true;
    expect((await app.inject({ method: "POST", url: "/api/downloads/504/retry" })).statusCode).toBe(200);
    await app.downloader.idle();
    expect(store.getDownload(504)).toMatchObject({ status: "done", attempts: 0, error: null });
    // Asking for it again from the series page does the same.
    expect((await queue(501)).json()).toEqual({ queued: 1 });
    await app.downloader.idle();
    expect(store.getDownload(501)?.status).toBe("done");
    expect((await app.inject({ method: "POST", url: "/api/downloads/999/retry" })).statusCode).toBe(404);
  });

  it("wakes up by itself when a chapter is due, including after a restart", async () => {
    let up = false;
    const { app, store, queue } = await setup(() => (up ? ok() : bad()));
    app.downloader.waits = { pageMs: [], chapterMs: [300], sourceMs: [] };
    await queue(501);
    await app.downloader.idle();
    expect(store.getDownload(501)?.status).toBe("queued");
    up = true;
    await expect.poll(() => store.getDownload(501)?.status, { timeout: 3000 }).toBe("done");
    await app.close();

    // A chapter left resting by an earlier run is picked up by the next one when it's due.
    store.queueDownloads({ mangaId: 10, title: "Nano Machine", sourceName: "Asura Scans", adult: false }, [{ id: 501 + 1, name: "Chapter 4", number: 4 }]);
    store.restDownload(502, new Date(Date.now() + 300));
    const next = await buildApp(loadConfig({ WEB_DIR: "./does-not-exist", DATA_DIR: mkdtempSync(join(tmpdir(), "sapphire-retry-")) }), { fetchImpl: fakeEngine(), store });
    next.downloader.waits = { pageMs: [], chapterMs: [], sourceMs: [] };
    expect(store.getDownload(502)?.status).toBe("queued");
    await expect.poll(() => store.getDownload(502)?.status, { timeout: 3000 }).toBe("failed"); // tried (the fake has no pages for it)
    await next.close();
  });
});
