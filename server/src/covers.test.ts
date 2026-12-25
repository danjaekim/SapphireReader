import { mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { asCover, CoverCache } from "./covers.js";
import { Store } from "./store.js";

let dir = "";
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "sapphire-covers-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const picture = (red: number, width = 900) => sharp({ create: { width, height: Math.round(width * 1.5), channels: 3, background: { r: red, g: 80, b: 120 } } }).jpeg().toBuffer();

describe("small covers", () => {
  it("are made once, kept over a restart, and made anew when the site changes the picture", async () => {
    let current = await picture(10);
    let reads = 0;
    const original = async () => (reads++, asCover(current, "image/jpeg"));
    const first = (await new CoverCache(dir).get(7, 480, original))!;
    expect(first.type).toBe("image/webp");
    expect(await sharp(first.bytes).metadata()).toMatchObject({ format: "webp", width: 480, height: 720 });

    const restarted = new CoverCache(dir);
    expect((await restarted.get(7, 480, original))!.tag).toBe(first.tag);
    expect(reads).toBe(1);

    // A day later: the old one still shows at once, and the changed picture is there the next time.
    current = await picture(200);
    const old = new Date(Date.now() - 25 * 3600 * 1000);
    for (const f of readdirSync(dir)) utimesSync(join(dir, f), old, old);
    const later = new CoverCache(dir);
    expect((await later.get(7, 480, original))!.tag).toBe(first.tag);
    await vi.waitFor(async () => expect((await later.get(7, 480, original))!.tag).not.toBe(first.tag));
    await vi.waitFor(() => expect(readdirSync(dir)).toHaveLength(1));
    expect(reads).toBe(2);
  });

  it("don't enlarge a small original, and send the original when it can't be read or isn't there", async () => {
    const cache = new CoverCache(dir);
    const tiny = (await cache.get(1, 480, async () => asCover(await picture(1, 120), "image/jpeg")))!;
    expect((await sharp(tiny.bytes).metadata()).width).toBe(120);
    const odd = asCover(Buffer.from([1, 2, 3]), "image/png");
    expect(await cache.get(2, 480, async () => odd)).toBe(odd);
    expect(await cache.get(3, 480, async () => null)).toBeNull();
    await expect(cache.get(4, 480, () => Promise.reject(new Error("engine down")))).rejects.toThrow("engine down");
  });

  it("stay under the limit, dropping the ones used longest ago, and make two at a time", async () => {
    let now = 0;
    let most = 0;
    const cache = new CoverCache(dir, {
      maxBytes: 3500,
      resize: async () => {
        most = Math.max(most, ++now);
        await new Promise((r) => setTimeout(r, 5));
        now--;
        return Buffer.alloc(1000);
      },
    });
    const get = (id: number) => cache.get(id, 160, async () => asCover(Buffer.from(`cover ${id}`), "image/jpeg"));
    await Promise.all([1, 2, 3].map(get));
    expect(most).toBe(2);
    // Which of the three was written first varies, so use them in a known order.
    for (const id of [2, 3, 1, 4]) await get(id);
    await vi.waitFor(() => expect(readdirSync(dir).map((f) => Number(f.split("-")[0])).sort()).toEqual([1, 3, 4]));
  });
});

describe("GET /api/manga/:id/thumbnail", () => {
  async function setup() {
    const bytes = await picture(10);
    const engine = (async (url: string | URL | Request) =>
      String(url).includes("/thumbnail") ? new Response(new Uint8Array(bytes), { headers: { "content-type": "image/jpeg" } }) : new Response("?", { status: 500 })) as typeof fetch;
    const store = new Store(":memory:");
    const app = await buildApp(loadConfig({ WEB_DIR: "./does-not-exist", DATA_DIR: dir }), { store, fetchImpl: engine });
    return { app, store, bytes };
  }

  it("gives a small copy, the original without a width, and nothing twice", async () => {
    const { app, bytes } = await setup();
    const small = await app.inject({ url: "/api/manga/5/thumbnail?w=160" });
    expect(small.headers["content-type"]).toBe("image/webp");
    expect((await sharp(small.rawPayload).metadata()).width).toBe(160);
    expect(small.headers["cache-control"]).toBe("private, max-age=86400");
    const again = await app.inject({ url: "/api/manga/5/thumbnail?w=160", headers: { "if-none-match": String(small.headers.etag) } });
    expect(again.statusCode).toBe(304);
    expect(again.rawPayload).toHaveLength(0);
    // Not one of the sizes: the original, so nobody can fill the disk with odd ones.
    for (const q of ["", "?w=481"]) expect((await app.inject({ url: `/api/manga/5/thumbnail${q}` })).rawPayload).toEqual(bytes);
  });

  it("keeps 18+ covers behind the lock, in the browser's own cache too", async () => {
    const { app, store } = await setup();
    const pin = await app.inject({ method: "POST", url: "/api/adult/pin", payload: { pin: "2468" } });
    const open = await app.inject({ method: "POST", url: "/api/adult/unlock", payload: { pin: "2468" } });
    const cookie = String(open.headers["set-cookie"] ?? pin.headers["set-cookie"]).split(";")[0];
    store.putSeriesAdult(5, true, "manual");
    const url = "/api/manga/5/thumbnail?w=480";
    const shown = await app.inject({ url, headers: { cookie } });
    expect(shown.statusCode).toBe(200);
    expect(shown.headers["cache-control"]).toBe("private, no-cache");
    expect((await app.inject({ url, headers: { "if-none-match": String(shown.headers.etag) } })).statusCode).toBe(403);
  });
});
