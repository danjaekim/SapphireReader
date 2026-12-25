// The test every spec imports: starts a fake engine and the real server on their own ports with a new
// database, once per spec file and worker, and fails a test when the page crashes.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";
import { startEngine } from "./engine.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const server = path.join(here, "..", "server");
const tsx = path.join(server, "node_modules", ".bin", "tsx");

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

export const test = base.extend({
  // Each spec file names itself with test.use({ library: "..." }), which gives it a server and database of its own.
  library: ["shared", { option: true, scope: "worker" }],
  engine: [
    async ({ library }, use) => {
      const engine = await startEngine();
      await use(engine);
      engine.close();
    },
    { scope: "worker" },
  ],
  sapphire: [
    async ({ engine }, use) => {
      const dataDir = mkdtempSync(path.join(tmpdir(), "sapphire-e2e-"));
      execFileSync(tsx, [path.join(here, "seed.ts"), path.join(dataDir, "sapphire.db")], { cwd: server });
      const port = await freePort();
      let log = "";
      const child = spawn(process.execPath, ["--import", "tsx", "--import", path.join(here, "no-internet.mjs"), "src/index.ts"], {
        cwd: server,
        env: { PATH: process.env.PATH, NODE_ENV: "production", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, WEB_DIR: path.join(here, "..", "web", "dist"), ENGINE_URL: engine.url, CHECK_INTERVAL_HOURS: "0" },
      });
      child.stdout.on("data", (d) => (log += d));
      child.stderr.on("data", (d) => (log += d));
      const url = `http://127.0.0.1:${port}`;
      for (let i = 0; ; i++) {
        if (await fetch(`${url}/api/health`).then((r) => r.ok, () => false)) break;
        if (i > 100 || child.exitCode !== null) throw new Error(`Sapphire didn't start:\n${log.slice(-4000)}`);
        await new Promise((r) => setTimeout(r, 150));
      }
      await use({ url, dataDir });
      child.kill();
      await new Promise((r) => (child.exitCode !== null ? r() : child.once("exit", r)));
      rmSync(dataDir, { recursive: true, force: true });
    },
    { scope: "worker", timeout: 60_000 },
  ],
  baseURL: async ({ sapphire }, use) => use(sapphire.url),
  page: async ({ page }, use) => {
    const crashes = [];
    page.on("pageerror", (e) => crashes.push(e.message));
    await use(page);
    expect(crashes, "errors thrown on the page").toEqual([]);
  },
});
export { expect };
