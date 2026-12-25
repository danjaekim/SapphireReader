import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { fakeEngine } from "./test-engine.js";

/** How the built web app is served: caching, the single-page fallback, and nothing outside its folder. */
describe("web app files", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeAll(async () => {
    const root = mkdtempSync(join(tmpdir(), "sapphire-web-"));
    const webDir = join(root, "public");
    mkdirSync(join(webDir, "assets"), { recursive: true });
    writeFileSync(join(webDir, "index.html"), "<title>Sapphire</title>");
    writeFileSync(join(webDir, "sw.js"), "// worker");
    writeFileSync(join(webDir, "assets", "index-abc123.js"), "// app");
    writeFileSync(join(root, "secret.txt"), "TOPSECRET");
    app = await buildApp(loadConfig({ WEB_DIR: webDir, DATA_DIR: root }), { fetchImpl: fakeEngine() });
    await app.listen({ port: 0, host: "127.0.0.1" });
  });
  afterAll(() => app.close());

  it("keeps hashed files for good and always re-checks the page and the service worker", async () => {
    expect((await app.inject("/assets/index-abc123.js")).headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    for (const url of ["/", "/index.html", "/sw.js"]) {
      const res = await app.inject(url);
      expect(res.statusCode, url).toBe(200);
      expect(res.headers["cache-control"], url).toBe("no-cache");
    }
    expect((await app.inject("/sw.js")).headers["content-type"]).toContain("javascript");
    const etag = String((await app.inject("/")).headers.etag);
    expect((await app.inject({ url: "/", headers: { "if-none-match": etag } })).statusCode).toBe(304);
  });

  it("serves the app for unknown pages but a plain 404 for unknown API addresses", async () => {
    const page = await app.inject("/some/old/link");
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Sapphire");
    expect(page.headers["cache-control"]).toBe("no-cache");
    const api = await app.inject("/api/nope");
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: "not found" });
  });

  it("never serves files outside its folder", async () => {
    const { port } = app.server.address() as AddressInfo;
    // Raw requests: fetch and inject tidy ".." away before sending.
    const raw = (path: string) =>
      new Promise<string>((resolve, reject) => {
        let out = "";
        const s = connect(port, "127.0.0.1", () => s.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
        s.on("data", (d) => (out += d)).on("end", () => resolve(out)).on("error", reject);
      });
    for (const path of ["/../secret.txt", "/assets/../../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/assets/..%2f..%2fsecret.txt", "/..%5csecret.txt", "//../secret.txt"]) {
      expect(await raw(path), path).not.toContain("TOPSECRET");
    }
  });
});
