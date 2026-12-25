import { type ChildProcess, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { backupPath, backupStatus, listBackups, runBackup, safetySnapshot, snapshot } from "./backup.js";
import { loadConfig } from "./config.js";
import { applyPendingRestore, BadBackup, confirmRestore, inspect, lastRestore, stageRestore, undoRestore } from "./restore.js";
import { SCHEMA_VERSION, Store } from "./store.js";

const temp = () => mkdtempSync(join(tmpdir(), "sapphire-restore-"));
const add = (store: Store, id: number, title: string) => store.addToLibrary({ mangaId: id, sourceId: "s", sourceName: null, title });
const titles = (dataDir: string) => {
  const s = new Store(join(dataDir, "sapphire.db"));
  try {
    return s.library(true).map((i) => i.title).sort();
  } finally {
    s.close();
  }
};
/** A data folder holding "New", with a backup from when it held "Old". */
function setup() {
  const dataDir = temp();
  const store = new Store(join(dataDir, "sapphire.db"));
  add(store, 1, "Old");
  const file = snapshot(store, dataDir, new Date("2026-12-20T12:00:00Z"));
  store.removeFromLibrary(1);
  add(store, 2, "New");
  return { dataDir, store, file, name: "sapphire-2026-12-20.db" };
}

describe("restoring a backup", () => {
  it("swaps it in at the next start, after saving how things were", () => {
    const { dataDir, store, file } = setup();
    const id = stageRestore(store, dataDir, file, "x");
    expect(store.library(true).map((i) => i.title)).toEqual(["New"]); // nothing changes while running
    store.close();
    expect(applyPendingRestore(dataDir)).toBe(true);
    expect(titles(dataDir)).toEqual(["Old"]);
    confirmRestore(dataDir);
    expect(lastRestore(dataDir)).toMatchObject({ id, ok: true });
    expect(applyPendingRestore(dataDir)).toBe(false); // once only
    expect(titles(dataDir)).toEqual(["Old"]);
    expect(readdirSync(join(dataDir, "restore"))).toEqual(["last.json"]);

    // The safety copy is in the list, and undoes it.
    const safety = listBackups({ dataDir }).find((b) => b.safety)!;
    const again = new Store(join(dataDir, "sapphire.db"));
    stageRestore(again, dataDir, backupPath({ dataDir }, "main", safety.name)!, "x");
    again.close();
    applyPendingRestore(dataDir);
    confirmRestore(dataDir);
    expect(titles(dataDir)).toEqual(["New"]);
  });

  it("keeps changes still in the write-ahead log when it has to be undone", () => {
    const { dataDir, store, file } = setup();
    stageRestore(store, dataDir, file, "x");
    // As if the app was killed: the newest change is only in the -wal file.
    add(store, 3, "Newest");
    const killed = temp();
    for (const f of readdirSync(dataDir).filter((f) => f.startsWith("sapphire.db"))) copyFileSync(join(dataDir, f), join(killed, f));
    mkdirSync(join(killed, "restore"));
    for (const f of ["pending.db", "state.json"]) copyFileSync(join(dataDir, "restore", f), join(killed, "restore", f));
    store.close();
    expect(existsSync(join(killed, "sapphire.db-wal"))).toBe(true);

    expect(applyPendingRestore(killed)).toBe(true);
    expect(existsSync(join(killed, "sapphire.db-wal"))).toBe(false); // the old log never meets the restored database
    // The app never came up, so the next start puts the old library back.
    expect(applyPendingRestore(killed)).toBe(false);
    expect(titles(killed)).toEqual(["New", "Newest"]);
    expect(lastRestore(killed)).toMatchObject({ ok: false });
  });

  it("recovers whatever step the swap was cut off at", () => {
    for (const moved of [["sapphire.db-wal"], ["sapphire.db-wal", "sapphire.db-shm", "sapphire.db"]]) {
      const { dataDir, store, file } = setup();
      stageRestore(store, dataDir, file, "x");
      const state = JSON.parse(readFileSync(join(dataDir, "restore", "state.json"), "utf8"));
      const cut = temp();
      mkdirSync(join(cut, "restore", "old"), { recursive: true });
      for (const f of readdirSync(dataDir).filter((f) => f.startsWith("sapphire.db"))) copyFileSync(join(dataDir, f), join(cut, f));
      store.close();
      writeFileSync(join(cut, "restore", "state.json"), JSON.stringify({ ...state, step: "swapping" }));
      for (const f of moved) renameSync(join(cut, f), join(cut, "restore", "old", f));
      expect(applyPendingRestore(cut)).toBe(false);
      expect(titles(cut)).toEqual(["New"]);
    }
  });

  it("undoing twice does no harm", () => {
    const { dataDir, store, file } = setup();
    stageRestore(store, dataDir, file, "x");
    store.close();
    applyPendingRestore(dataDir);
    undoRestore(dataDir, "no");
    undoRestore(dataDir, "no");
    expect(titles(dataDir)).toEqual(["New"]);
  });

  it("keeps today's PIN, passkeys and list of downloaded chapters, and locks everyone out", () => {
    const { dataDir, store } = setup();
    const manga = { mangaId: 1, title: "Old", sourceName: null, adult: false };
    const old = new Store(join(temp(), "old.db"));
    old.setSetting("adult_pin", "old-pin");
    old.setSetting("anilist_user", "me");
    old.queueDownloads(manga, [{ id: 5, name: "5", number: 5 }]);
    const file = join(temp(), "old-copy.db");
    old.backupTo(file);
    store.setSetting("adult_pin", "todays-pin");
    store.setSetting("adult_sessions", "{}");
    store.addPasskey({ id: "key", publicKey: new Uint8Array([1, 2]), counter: 3, transports: [], name: "Phone" });
    store.queueDownloads(manga, [{ id: 6, name: "6", number: 6 }]);
    stageRestore(store, dataDir, file, "x");
    store.close();
    applyPendingRestore(dataDir);
    const now = new Store(join(dataDir, "sapphire.db"));
    expect(now.getSetting("adult_pin")).toBe("todays-pin");
    expect(now.getSetting("adult_sessions")).toBeNull();
    expect(now.getSetting("anilist_user")).toBe("me");
    expect(now.passkeys()).toMatchObject([{ id: "key", counter: 3 }]);
    expect(now.downloads(true).map((d) => d.chapterId)).toEqual([6]);
    now.close();
  });

  it("refuses files that aren't a sound Sapphire backup", () => {
    const { dataDir, store, file } = setup();
    const dir = temp();
    const text = join(dir, "text.db");
    writeFileSync(text, "hello");
    expect(() => inspect(text)).toThrow("isn't a Sapphire backup");

    const other = join(dir, "other.db");
    new DatabaseSync(other).exec("CREATE TABLE recipes (id INTEGER)");
    expect(() => inspect(other)).toThrow("isn't a Sapphire backup");

    const cut = join(dir, "cut.db");
    writeFileSync(cut, readFileSync(file).subarray(0, 9000));
    expect(() => inspect(cut)).toThrow("damaged");

    const change = (name: string, sql: string) => {
      const path = join(dir, name);
      copyFileSync(file, path);
      const db = new DatabaseSync(path);
      db.exec(sql);
      db.close();
      return path;
    };
    expect(() => inspect(change("newer.db", `PRAGMA user_version = ${SCHEMA_VERSION + 1}`))).toThrow("newer version");
    expect(() => inspect(change("trigger.db", "CREATE TRIGGER t AFTER INSERT ON library BEGIN DELETE FROM library; END"))).toThrow("isn't a Sapphire backup");

    // A refused restore leaves nothing behind.
    expect(() => stageRestore(store, dataDir, cut, "x")).toThrow(BadBackup);
    store.close();
    expect(applyPendingRestore(dataDir)).toBe(false);
    expect(titles(dataDir)).toEqual(["New"]);
  });

  it("takes a backup from before versions were saved, with missing tables and columns", () => {
    const { dataDir, store } = setup();
    const path = join(temp(), "first.db");
    const db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE library (manga_id INTEGER PRIMARY KEY, source_id TEXT NOT NULL, source_name TEXT, title TEXT NOT NULL, added_at TEXT NOT NULL, chapter_numbers TEXT NOT NULL DEFAULT '[]', checked_at TEXT);
      CREATE TABLE progress (manga_id INTEGER PRIMARY KEY, chapter_id INTEGER NOT NULL, chapter_number REAL NOT NULL, chapter_name TEXT NOT NULL, page_index INTEGER NOT NULL, page_offset REAL NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE chapters_read (manga_id INTEGER NOT NULL, chapter_id INTEGER NOT NULL, read_at TEXT NOT NULL, PRIMARY KEY (manga_id, chapter_id));
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO library (manga_id, source_id, title, added_at) VALUES (9, 's', 'Ancient', '2026-11-01');
    `);
    db.close();
    stageRestore(store, dataDir, path, "x");
    store.close();
    applyPendingRestore(dataDir);
    expect(titles(dataDir)).toEqual(["Ancient"]);
  });
});

describe("backups in two places", () => {
  it("copies to the second place, and one failing doesn't affect the other", () => {
    const { dataDir, store } = setup();
    const second = temp();
    const dirs = { dataDir, backupDir2: second };
    expect(runBackup(store, dirs)).toMatchObject({ main: { error: null }, second: { error: null } });
    expect(readdirSync(second)).toHaveLength(1);
    expect(listBackups(dirs).filter((b) => b.place === "second")).toHaveLength(1);

    const gone = { dataDir, backupDir2: join(second, "unplugged") };
    const status = runBackup(store, gone);
    expect(status.main.error).toBeNull();
    expect(status.second.error).toContain("isn't there");
    expect(status.second.lastOk).not.toBeNull(); // still says when it last worked
    expect(backupStatus(gone)).toEqual(status);
    expect(existsSync(gone.backupDir2)).toBe(false); // never makes the folder up
  });

  it("keeps seven daily and three safety copies, and leaves other files alone", () => {
    const { dataDir, store } = setup();
    const second = temp();
    writeFileSync(join(second, "sapphire-notes.db"), "mine");
    for (let day = 10; day <= 19; day++) {
      runBackup(store, { dataDir, backupDir2: second }, undefined, new Date(`2026-12-${day}T12:00:00Z`));
      safetySnapshot(store, dataDir, new Date(`2026-12-${day}T13:00:00Z`));
    }
    const items = listBackups({ dataDir, backupDir2: second });
    expect(items.filter((b) => b.place === "second")).toHaveLength(7);
    expect(items.filter((b) => b.place === "main" && !b.safety)).toHaveLength(7);
    expect(items.filter((b) => b.safety)).toHaveLength(3);
    expect(readdirSync(second)).toContain("sapphire-notes.db");
  });

  it("only ever opens listed names", () => {
    const { dataDir, name } = setup();
    expect(backupPath({ dataDir }, "main", name)).toBe(join(dataDir, "backups", name));
    for (const bad of ["../sapphire.db", "/etc/passwd", `../backups/${name}`, `${name}\0`, "", 5, null]) expect(backupPath({ dataDir }, "main", bad)).toBeNull();
    expect(backupPath({ dataDir }, "second", name)).toBeNull();
    expect(backupPath({ dataDir }, "elsewhere", name)).toBeNull();
  });
});

describe("restore over the API", () => {
  async function api() {
    const s = setup();
    const restarts: number[] = [];
    const app = await buildApp(loadConfig({ WEB_DIR: "./does-not-exist", DATA_DIR: s.dataDir }), { store: s.store, restart: () => restarts.push(1) });
    return { ...s, app, restarts };
  }
  const octet = { "content-type": "application/octet-stream" };

  it("lists, checks and restores, then restarts", async () => {
    const { app, dataDir, name, restarts } = await api();
    expect((await app.inject("/api/backups")).json()).toMatchObject({ locked: false, second: null, items: [{ name, place: "main", safety: false }] });
    const check = await app.inject({ method: "POST", url: "/api/backups/check", payload: { place: "main", name } });
    expect(check.json()).toMatchObject({ backup: { series: 1 }, now: { series: 1 } });
    expect((await app.inject({ method: "POST", url: "/api/backups/restore", payload: { place: "main", name: "../../etc/passwd" } })).statusCode).toBe(404);
    expect(existsSync(join(dataDir, "restore", "state.json"))).toBe(false);
    const res = await app.inject({ method: "POST", url: "/api/backups/restore", payload: { place: "main", name } });
    expect(res.json().id).toBeTruthy();
    expect((await app.inject({ method: "POST", url: "/api/backups/restore", payload: { place: "main", name } })).statusCode).toBe(409);
    expect(existsSync(join(dataDir, "restore", "pending.db"))).toBe(true);
    expect(restarts.length).toBeLessThanOrEqual(1);
  });

  it("takes a file from this device, and refuses a wrong one", async () => {
    const { app, file, dataDir } = await api();
    const bad = await app.inject({ method: "POST", url: "/api/backups/upload", headers: octet, payload: Buffer.from("not a database at all") });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error).toContain("isn't a Sapphire backup");
    expect((await app.inject({ method: "POST", url: "/api/backups/restore", payload: { upload: true } })).statusCode).toBe(404);
    const good = await app.inject({ method: "POST", url: "/api/backups/upload", headers: octet, payload: readFileSync(file) });
    expect(good.json()).toMatchObject({ backup: { series: 1 } });
    expect((await app.inject({ method: "POST", url: "/api/backups/restore", payload: { upload: true } })).statusCode).toBe(200);
    expect(existsSync(join(dataDir, "restore", "state.json"))).toBe(true);
    // No other route takes file uploads.
    expect((await app.inject({ method: "POST", url: "/api/downloads", headers: octet, payload: Buffer.from("x") })).statusCode).toBe(415);
  });

  it("needs the PIN once one is set", async () => {
    const { app, name, file } = await api();
    const cookie = String((await app.inject({ method: "POST", url: "/api/adult/pin", payload: { pin: "4321" } })).headers["set-cookie"]).split(";")[0];
    expect((await app.inject("/api/backups")).json().locked).toBe(true);
    for (const [url, payload, headers] of [
      ["check", { place: "main", name }, {}],
      ["restore", { place: "main", name }, {}],
      ["upload", readFileSync(file), octet],
    ] as const) {
      expect((await app.inject({ method: "POST", url: `/api/backups/${url}`, payload, headers })).statusCode, url).toBe(403);
    }
    expect((await app.inject({ method: "POST", url: "/api/backups/check", payload: { place: "main", name }, headers: { cookie } })).statusCode).toBe(200);
  });
});

describe("restore with the real server", () => {
  it("exits cleanly, comes back with the backup, and undoes one it can't start with", async () => {
    const { dataDir, store, name, file } = setup();
    store.close();
    const port = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const { port } = s.address() as net.AddressInfo;
        s.close(() => resolve(port));
      });
    });
    const url = `http://127.0.0.1:${port}`;
    const run = async () => {
      const child: ChildProcess = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
        env: { PATH: process.env.PATH, HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, WEB_DIR: "./none", ENGINE_URL: "http://127.0.0.1:9" },
        stdio: "ignore",
      });
      const exit = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
      await expect.poll(() => fetch(`${url}/api/health`).then((r) => r.ok, () => false), { timeout: 15_000, interval: 100 }).toBe(true);
      return { child, exit };
    };
    const get = async (path: string) => (await fetch(url + path)).json() as Promise<Record<string, any>>;

    const first = await run();
    const res = await fetch(`${url}/api/backups/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ place: "main", name }) });
    const { id } = (await res.json()) as { id: string };
    expect(await first.exit).toBe(0);
    const second = await run();
    expect((await get("/api/library")).items.map((i: { title: string }) => i.title)).toEqual(["Old"]);
    expect((await get("/api/backups")).lastRestore).toMatchObject({ id, ok: true });
    second.child.kill();
    await second.exit;

    // A staged database that turns out unusable: the same start goes back to the library that worked.
    copyFileSync(file, join(dataDir, "restore", "pending.db"));
    const broken = new DatabaseSync(join(dataDir, "restore", "pending.db"));
    broken.exec("DROP TABLE settings; CREATE VIEW settings AS SELECT 1 AS key");
    broken.close();
    writeFileSync(join(dataDir, "restore", "state.json"), JSON.stringify({ id: "2", from: "x", step: "staged" }));
    const third = await run();
    expect((await get("/api/library")).items.map((i: { title: string }) => i.title)).toEqual(["Old"]);
    expect((await get("/api/backups")).lastRestore).toMatchObject({ id: "2", ok: false });
    third.child.kill();
    await third.exit;
  }, 60_000);
});
