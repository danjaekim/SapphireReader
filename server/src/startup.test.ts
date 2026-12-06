import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Store } from "./store.js";
import { fakeEngine } from "./test-engine.js";

const config = loadConfig({ WEB_DIR: "./does-not-exist" });

/** The app must start with saved merges and version labels already in the database (a restart after merging). */
describe("startup with saved merges", () => {
  it("boots when a merged series has a version label", async () => {
    const store = new Store(":memory:");
    store.mergeTitles("foo censored", "Foo Censored", "foo", "Foo", { alias: 2, canon: 1 });
    store.setVersion(1, "Uncensored");
    store.setVersion(2, "Censored");
    const app = await buildApp(config, { fetchImpl: fakeEngine(), store });
    expect((await app.inject({ url: "/api/library" })).statusCode).toBe(200);
    await app.close();
  });
});
