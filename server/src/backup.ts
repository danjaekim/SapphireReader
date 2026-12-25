import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "./store.js";

const PREFIX = "sapphire-";
/** Copies made just before a restore, so a restore can itself be undone. */
const SAFETY_PREFIX = "before-restore-";
const KEEP = 7;
const KEEP_SAFETY = 3;
/** The only file names ever read back: nothing with a path in it can match. */
const NAME = /^(sapphire-\d{4}-\d{2}-\d{2}|before-restore-[\dTZ-]+)\.db$/;

export const backupName = (d = new Date()) => `${PREFIX}${d.toISOString().slice(0, 10)}.db`;

/** "main" is the data folder (same drive as the library itself), "second" is BACKUP_DIR_2. */
export type BackupPlace = "main" | "second";
export interface BackupDirs {
  dataDir: string;
  backupDir2?: string;
}
export interface BackupFile {
  place: BackupPlace;
  name: string;
  at: string;
  bytes: number;
  /** Made automatically before a restore, rather than daily. */
  safety: boolean;
}
export interface PlaceStatus {
  lastOk: string | null;
  /** Why the latest try failed; null when it worked. */
  error: string | null;
  errorAt: string | null;
}
export type BackupStatus = Record<BackupPlace, PlaceStatus>;

const mainDir = (dirs: BackupDirs) => join(dirs.dataDir, "backups");
const dirOf = (dirs: BackupDirs, place: BackupPlace) => (place === "main" ? mainDir(dirs) : (dirs.backupDir2 ?? ""));

function prune(dir: string, prefix: string, keep: number): void {
  const old = readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && NAME.test(f))
    .sort()
    .reverse()
    .slice(keep);
  for (const f of old) rmSync(join(dir, f));
}

/** Writes the copy under a temporary name first, so a copy that fails halfway never replaces a good one. */
function write(store: Store, dir: string, name: string): string {
  const file = join(dir, name);
  const part = `${file}.part`;
  rmSync(part, { force: true });
  try {
    store.backupTo(part);
    renameSync(part, file);
  } finally {
    rmSync(part, { force: true });
  }
  return file;
}

/** Writes today's snapshot into `<data>/backups` and deletes all but the newest seven. */
export function snapshot(store: Store, dataDir: string, now = new Date()): string {
  const dir = mainDir({ dataDir });
  const file = write(store, dir, backupName(now)); // one snapshot per day; a later run replaces it
  prune(dir, PREFIX, KEEP);
  return file;
}

/** A copy of everything as it is right now, kept apart from the daily ones. */
export function safetySnapshot(store: Store, dataDir: string, now = new Date()): string {
  const dir = mainDir({ dataDir });
  const file = write(store, dir, `${SAFETY_PREFIX}${now.toISOString().slice(0, 19).replace(/:/g, "-")}Z.db`);
  prune(dir, SAFETY_PREFIX, KEEP_SAFETY);
  return file;
}

/** Copies a snapshot to the second place. The folder must already exist: a missing one means the drive isn't there. */
function copyToSecond(file: string, dir: string, name: string): void {
  if (!existsSync(dir)) throw new Error("The folder isn't there. Is the drive connected?");
  const to = join(dir, name);
  const part = `${to}.part`;
  try {
    copyFileSync(file, part);
    renameSync(part, to);
  } finally {
    rmSync(part, { force: true });
  }
  prune(dir, PREFIX, KEEP);
}

const statusFile = (dirs: BackupDirs) => join(dirs.dataDir, "backup-status.json");
const never = (): PlaceStatus => ({ lastOk: null, error: null, errorAt: null });

/** Kept in a file next to the database rather than in it, so a restore doesn't bring back an old one. */
export function backupStatus(dirs: BackupDirs): BackupStatus {
  try {
    const saved = JSON.parse(readFileSync(statusFile(dirs), "utf8")) as Partial<BackupStatus>;
    return { main: { ...never(), ...saved.main }, second: { ...never(), ...saved.second } };
  } catch {
    return { main: never(), second: never() };
  }
}

/** The daily backup: a snapshot here, then a copy in the second place if there is one. Never throws. */
export function runBackup(store: Store, dirs: BackupDirs, warn: (err: unknown, what: string) => void = () => {}, now = new Date()): BackupStatus {
  const status = backupStatus(dirs);
  const attempt = (place: BackupPlace, run: () => void) => {
    try {
      run();
      status[place] = { lastOk: now.toISOString(), error: null, errorAt: null };
    } catch (err) {
      warn(err, place === "main" ? "backup failed" : "copying the backup to the second place failed");
      status[place] = { ...status[place], error: err instanceof Error ? err.message : "unknown error", errorAt: now.toISOString() };
    }
  };
  let file: string | null = null;
  attempt("main", () => void (file = snapshot(store, dirs.dataDir, now)));
  if (dirs.backupDir2) {
    const second = dirs.backupDir2;
    attempt("second", () => {
      // When the data drive can't take the snapshot (full, failing), the second place still gets one.
      if (file) copyToSecond(file, second, backupName(now));
      else {
        if (!existsSync(second)) throw new Error("The folder isn't there. Is the drive connected?");
        write(store, second, backupName(now));
        prune(second, PREFIX, KEEP);
      }
    });
  }
  try {
    writeFileSync(statusFile(dirs), JSON.stringify(status));
  } catch (err) {
    warn(err, "couldn't save the backup status");
  }
  return status;
}

/** The second place sits on the same drive as the library, so it wouldn't survive that drive failing. */
export function sameDrive(dirs: BackupDirs): boolean {
  try {
    return !!dirs.backupDir2 && statSync(dirs.backupDir2).dev === statSync(dirs.dataDir).dev;
  } catch {
    return false;
  }
}

/** Every backup in both places, newest first. */
export function listBackups(dirs: BackupDirs): BackupFile[] {
  const out: BackupFile[] = [];
  for (const place of ["main", "second"] as const) {
    const dir = dirOf(dirs, place);
    if (!dir || !existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!NAME.test(name)) continue;
      const s = statSync(join(dir, name));
      if (s.isFile()) out.push({ place, name, at: s.mtime.toISOString(), bytes: s.size, safety: name.startsWith(SAFETY_PREFIX) });
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at) || a.place.localeCompare(b.place));
}

/** The file for a backup that was listed, or null for any other name. */
export function backupPath(dirs: BackupDirs, place: unknown, name: unknown): string | null {
  if ((place !== "main" && place !== "second") || typeof name !== "string" || !NAME.test(name)) return null;
  const dir = dirOf(dirs, place);
  const file = dir ? join(dir, name) : "";
  return file && existsSync(file) ? file : null;
}
