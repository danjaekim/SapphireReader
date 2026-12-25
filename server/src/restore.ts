import { copyFileSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { type BackupDirs, backupPath, backupStatus, listBackups, safetySnapshot, sameDrive } from "./backup.js";
import { SCHEMA_VERSION, Store } from "./store.js";

/**
 * Putting a backup back. The app has the database open, so the swap happens at the next start:
 *
 * 1. `stageRestore` checks a copy of the backup, brings it up to date, and leaves it in `<data>/restore/pending.db`.
 *    Nothing in use has been touched yet. The app then exits and Docker starts it again.
 * 2. `applyPendingRestore` (index.ts, before the database is opened) moves the current database into
 *    `restore/old/` and the staged one into its place.
 * 3. Once the app is up, `confirmRestore` throws the old one away. If it doesn't get that far, whether it fails
 *    in the same start or is found unfinished by the next one, `undoRestore` puts the old database back.
 */

export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;
const DB = "sapphire.db";
/** SQLite's side files; the write-ahead log can hold the newest changes, so it always travels with its database. */
const SIDE = [`${DB}-wal`, `${DB}-shm`];

const dirOf = (dataDir: string) => join(dataDir, "restore");
const stateFile = (dataDir: string) => join(dirOf(dataDir), "state.json");
const resultFile = (dataDir: string) => join(dirOf(dataDir), "last.json");
const pendingFile = (dataDir: string) => join(dirOf(dataDir), "pending.db");
export const uploadFile = (dataDir: string) => join(dirOf(dataDir), "uploaded.db");

interface State {
  id: string;
  /** What was restored, in words, for the message afterwards. */
  from: string;
  /** staged: ready to swap at the next start. swapping: files are moving or the app hasn't come up since. */
  step: "staged" | "swapping";
}
export interface RestoreResult {
  id: string;
  from: string;
  at: string;
  ok: boolean;
  error?: string;
}
export interface BackupSummary {
  series: number;
  chaptersRead: number;
  lastRead: string | null;
}

/** A problem with the chosen file, worded for the person who chose it. */
export class BadBackup extends Error {}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}
/** Written aside and renamed, so a crash never leaves half a file. */
function writeJson(path: string, value: unknown): void {
  writeFileSync(`${path}.part`, JSON.stringify(value));
  renameSync(`${path}.part`, path);
}
const removeDb = (file: string) => ["", "-wal", "-shm", "-journal"].forEach((s) => rmSync(file + s, { force: true }));

export const lastRestore = (dataDir: string) => readJson<RestoreResult>(resultFile(dataDir));

/** Checks that a file is an undamaged Sapphire database this version can read, and says what's in it. Opens the file, so give it a copy. */
export function inspect(file: string): BackupSummary {
  const head = Buffer.alloc(16);
  const fd = openSync(file, "r");
  try {
    readSync(fd, head, 0, 16, 0);
  } finally {
    closeSync(fd);
  }
  if (head.toString("latin1") !== "SQLite format 3\0") throw new BadBackup("That isn't a Sapphire backup.");
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { enableForeignKeyConstraints: false });
    db.exec("PRAGMA trusted_schema = OFF");
    const check = db.prepare("PRAGMA integrity_check(1)").get() as { integrity_check: string };
    if (check.integrity_check !== "ok") throw new BadBackup("That backup is damaged.");
    const objects = db.prepare("SELECT type, name FROM sqlite_schema").all() as { type: string; name: string }[];
    const tables = new Set(objects.filter((o) => o.type === "table").map((o) => o.name));
    // Sapphire has no triggers or views; a file with some was made by something else.
    if (["library", "progress", "chapters_read", "settings"].some((t) => !tables.has(t)) || objects.some((o) => o.type === "trigger" || o.type === "view")) {
      throw new BadBackup("That isn't a Sapphire backup.");
    }
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version > SCHEMA_VERSION) throw new BadBackup("That backup was made by a newer version of Sapphire. Update Sapphire first, then restore it.");
    const count = (sql: string) => (db!.prepare(sql).get() as { n: number }).n;
    return {
      series: count("SELECT COUNT(*) AS n FROM library"),
      chaptersRead: count("SELECT COUNT(*) AS n FROM chapters_read"),
      lastRead: (db.prepare("SELECT MAX(updated_at) AS at FROM progress").get() as { at: string | null }).at,
    };
  } catch (err) {
    if (err instanceof BadBackup) throw err;
    throw new BadBackup("That backup is damaged.");
  } finally {
    db?.close();
  }
}

/** What's in a backup, without touching the backup itself. */
export function summarize(file: string, dataDir: string): BackupSummary {
  mkdirSync(dirOf(dataDir), { recursive: true });
  const copy = join(dirOf(dataDir), "checking.db");
  removeDb(copy);
  try {
    copyFileSync(file, copy);
    return inspect(copy);
  } finally {
    removeDb(copy);
  }
}

/** Gets a backup ready to swap in at the next start, after saving everything as it is now. */
export function stageRestore(store: Store, dataDir: string, file: string, from: string): string {
  mkdirSync(dirOf(dataDir), { recursive: true });
  const pending = pendingFile(dataDir);
  const copy = join(dirOf(dataDir), "staging.db");
  removeDb(copy);
  removeDb(pending);
  try {
    copyFileSync(file, copy);
    inspect(copy);
    let next: Store | null = null;
    try {
      // Opening it brings an older backup up to date; reading the library shows it really works.
      next = new Store(copy);
      next.keepFrom(store);
      next.library(true);
    } catch (err) {
      throw new BadBackup(`That backup couldn't be opened: ${err instanceof Error ? err.message : "unknown error"}`);
    } finally {
      next?.close(); // the last connection to close folds the write-ahead log back in
    }
    if (existsSync(`${copy}-wal`) && statSync(`${copy}-wal`).size > 0) throw new Error("The restored copy didn't close cleanly.");
    safetySnapshot(store, dataDir);
    renameSync(copy, pending);
    const id = `${Date.now()}`;
    writeJson(stateFile(dataDir), { id, from, step: "staged" } satisfies State);
    return id;
  } finally {
    removeDb(copy);
  }
}

/** Puts the previous database back after a restore that didn't work out. Safe to run again if it's interrupted. */
export function undoRestore(dataDir: string, error: string): void {
  const state = readJson<State>(stateFile(dataDir));
  const old = join(dirOf(dataDir), "old");
  if (existsSync(join(old, DB))) {
    // The old database is still aside, so what's in place is the restored one.
    removeDb(join(dataDir, DB));
    renameSync(join(old, DB), join(dataDir, DB));
  }
  for (const f of SIDE) if (existsSync(join(old, f))) renameSync(join(old, f), join(dataDir, f));
  removeDb(pendingFile(dataDir));
  writeJson(resultFile(dataDir), { id: state?.id ?? "", from: state?.from ?? "", at: new Date().toISOString(), ok: false, error } satisfies RestoreResult);
  rmSync(stateFile(dataDir), { force: true });
  rmSync(old, { recursive: true, force: true });
}

/** Swaps in a staged restore; run before the database is opened. True if one was swapped in and needs confirming. */
export function applyPendingRestore(dataDir: string): boolean {
  const state = readJson<State>(stateFile(dataDir));
  rmSync(uploadFile(dataDir), { force: true });
  if (!state) return false;
  if (state.step === "swapping") {
    undoRestore(dataDir, "Sapphire didn't start with the backup in place, so your library was put back as it was.");
    return false;
  }
  const old = join(dirOf(dataDir), "old");
  rmSync(old, { recursive: true, force: true }); // left by an earlier restore, if anything
  if (!existsSync(pendingFile(dataDir))) {
    undoRestore(dataDir, "The backup's copy went missing before it could be put in place.");
    return false;
  }
  mkdirSync(old, { recursive: true });
  writeJson(stateFile(dataDir), { ...state, step: "swapping" } satisfies State);
  try {
    // The database itself moves last: while it's still in place, undoing only has to bring the side files back.
    for (const f of [...SIDE, DB]) if (existsSync(join(dataDir, f))) renameSync(join(dataDir, f), join(old, f));
    renameSync(pendingFile(dataDir), join(dataDir, DB));
    return true;
  } catch (err) {
    undoRestore(dataDir, err instanceof Error ? err.message : "unknown error");
    return false;
  }
}

/** The app came up with the restored database: the old one can go (the safety snapshot stays in the list). */
export function confirmRestore(dataDir: string): void {
  const state = readJson<State>(stateFile(dataDir));
  writeJson(resultFile(dataDir), { id: state?.id ?? "", from: state?.from ?? "", at: new Date().toISOString(), ok: true } satisfies RestoreResult);
  rmSync(stateFile(dataDir), { force: true });
  rmSync(join(dirOf(dataDir), "old"), { recursive: true, force: true });
}

/** `open` says whether this browser may handle backups: they hold the 18+ library and the PIN's hash. */
export async function restoreRoutes(
  app: FastifyInstance,
  { store, dirs, open, restart }: { store: Store; dirs: BackupDirs; open: (req: FastifyRequest) => boolean; restart?: () => void },
): Promise<void> {
  const { dataDir } = dirs;
  const LOCKED = { error: "Turn on 18+ mode (PIN) first: backups include your 18+ library." };
  // One at a time, and none once the restart is on its way.
  let busy = false;

  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));

  app.get("/api/backups", async (req) => ({
    items: listBackups(dirs),
    status: backupStatus(dirs),
    second: dirs.backupDir2 ? { sameDrive: sameDrive(dirs) } : null,
    lastRestore: lastRestore(dataDir),
    locked: !open(req),
  }));

  /** The file meant by a request: the uploaded one, or one from the list. */
  const chosen = (b: { upload?: unknown; place?: unknown; name?: unknown } | undefined) =>
    b?.upload === true ? (existsSync(uploadFile(dataDir)) ? uploadFile(dataDir) : null) : backupPath(dirs, b?.place, b?.name);

  // What's in a backup next to what's here now, to look at before restoring.
  app.post<{ Body: { upload?: unknown; place?: unknown; name?: unknown } }>("/api/backups/check", async (req, reply) => {
    if (!open(req)) return reply.code(403).send(LOCKED);
    const file = chosen(req.body);
    if (!file) return reply.code(404).send({ error: "That backup is gone." });
    try {
      return { backup: summarize(file, dataDir), now: store.summary() };
    } catch (err) {
      if (err instanceof BadBackup) return reply.code(422).send({ error: err.message });
      throw err;
    }
  });

  // A backup file from this device; it waits here until it's restored or the app restarts.
  app.post("/api/backups/upload", { bodyLimit: MAX_UPLOAD_BYTES }, async (req, reply) => {
    if (!open(req)) return reply.code(403).send(LOCKED);
    const body = req.body as Readable | undefined;
    if (typeof body?.pipe !== "function") return reply.code(400).send({ error: "Send the backup file itself." });
    if (busy) return reply.code(409).send({ error: "Another backup is being handled right now." });
    busy = true;
    const part = `${uploadFile(dataDir)}.part`;
    try {
      mkdirSync(dirOf(dataDir), { recursive: true });
      let size = 0;
      const limit = new Transform({
        transform(chunk: Buffer, _enc, done) {
          size += chunk.length;
          done(size > MAX_UPLOAD_BYTES ? new BadBackup("That file is too big to be a Sapphire backup.") : null, chunk);
        },
      });
      await pipeline(body, limit, createWriteStream(part));
      const summary = summarize(part, dataDir);
      renameSync(part, uploadFile(dataDir));
      return { backup: summary, now: store.summary() };
    } catch (err) {
      if (err instanceof BadBackup) return reply.code(422).send({ error: err.message });
      throw err;
    } finally {
      busy = false;
      rmSync(part, { force: true });
    }
  });

  app.post<{ Body: { upload?: unknown; place?: unknown; name?: unknown } }>("/api/backups/restore", async (req, reply) => {
    if (!open(req)) return reply.code(403).send(LOCKED);
    if (!restart) return reply.code(501).send({ error: "This copy of Sapphire can't restart itself, so it can't restore a backup." });
    const file = chosen(req.body);
    if (!file) return reply.code(404).send({ error: "That backup is gone." });
    if (busy) return reply.code(409).send({ error: "Another backup is being handled right now." });
    busy = true;
    try {
      const id = stageRestore(store, dataDir, file, req.body.upload === true ? "the file you chose" : (req.body.name as string));
      // Only once the answer is on its way, or the browser would see a dropped connection.
      reply.raw.once("close", () => setTimeout(restart, 200));
      return { id };
    } catch (err) {
      busy = false;
      if (err instanceof BadBackup) return reply.code(422).send({ error: err.message });
      req.log.error(err, "restore failed");
      return reply.code(500).send({ error: `Nothing was changed: ${err instanceof Error ? err.message : "unknown error"}` });
    }
  });
}
