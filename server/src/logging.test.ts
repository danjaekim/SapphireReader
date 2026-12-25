import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { loggerOptions, logLevel } from "./logging.js";

async function logged(level: string) {
  const lines: string[] = [];
  const app = Fastify({ logger: { ...loggerOptions(level), stream: { write: (line: string) => void lines.push(line) } } });
  app.get("/api/search", async () => ({}));
  app.get("/api/broken", async () => {
    throw new Error("boom");
  });
  await app.inject({ url: "/api/search?q=zzsecret" });
  await app.inject({ url: "/api/broken?q=zzsecret" });
  app.log.warn("the app's own warning");
  await app.close();
  return lines.join("");
}

describe("logging", () => {
  it("writes only warnings and errors unless asked for more", async () => {
    const out = await logged(logLevel(undefined));
    expect(out).not.toContain("/api/search");
    expect(out).toContain("boom");
    expect(out).toContain("the app's own warning");
    expect(out).not.toContain("zzsecret");
  });
  it("leaves the query string out when every request is logged", async () => {
    const out = await logged(logLevel("INFO"));
    expect(out).toContain('"url":"/api/search"');
    expect(out).not.toContain("zzsecret");
  });
  it("ignores a level it doesn't know", () => {
    expect(logLevel("loud")).toBe("warn");
  });
});
