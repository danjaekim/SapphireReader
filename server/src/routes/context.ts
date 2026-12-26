import type { FastifyInstance } from "fastify";
import type { AdultGate } from "../adult.js";
import type { AnswerCache } from "../answers.js";
import type { AppOptions } from "../app.js";
import type { Config } from "../config.js";
import type { Downloader } from "../downloader.js";
import type { createNotifier } from "../notify.js";
import type { Passkeys } from "../passkeys.js";
import { displayTitle, type Scope, type SourceReport } from "../search.js";
import type { Store } from "../store.js";
import type { Series } from "./series.js";
import type { System } from "./system.js";
import type { Taste } from "./taste.js";
import type { Adult } from "./adult.js";
import type { Sources } from "./sources.js";
import type { Recs } from "./recs.js";
import type { Merges } from "./merges.js";
import type { Similar } from "./similar.js";
import type { Mangabaka } from "./mangabaka.js";
import type { Library } from "./library.js";
import type { Collections } from "./collections.js";
import type { Covers } from "./covers.js";
import type { Checks } from "./checks.js";

const rawVersion = process.env.APP_VERSION ?? "dev";
// A full commit hash is unreadable in the UI; keep the short form.
export const VERSION = /^[0-9a-f]{40}$/.test(rawVersion) ? rawVersion.slice(0, 7) : rawVersion;

export const LATEST_TTL_MS = 10 * 60 * 1000;

/** What every part of the server shares, made once in `buildApp`. */
export interface AppBase {
  app: FastifyInstance;
  config: Config;
  options: AppOptions;
  fetchImpl: typeof fetch | undefined;
  store: Store;
  notify: ReturnType<typeof createNotifier>;
  gate: AdultGate;
  passkeys: Passkeys;
  downloader: Downloader;
  /** "all" while this browser has unlocked 18+ mode, else "safe". */
  scopeFor: (req: { headers: { cookie?: string } }) => Scope;
  report: SourceReport;
  /** Lists already fetched for Search, genres and Discover. */
  answers: AnswerCache;
}

/**
 * The base, plus what each routes file offers the others (`ctx.merges.mergedWith(...)`). `buildApp` fills those in
 * as it goes, so use them inside handlers and functions, never while a routes file is being set up.
 */
export interface AppContext extends AppBase {
  series: Series;
  system: System;
  taste: Taste;
  adult: Adult;
  sources: Sources;
  recs: Recs;
  merges: Merges;
  similar: Similar;
  mangabaka: Mangabaka;
  library: Library;
  checks: Checks;
  collections: Collections;
  covers: Covers;
}

/** Results come in pages (infinite scroll); anything odd means page 1. */
export const pageOf = (v: string | undefined) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 50 ? n : 1;
};

export class LockedError extends Error {
  constructor() {
    super("18+ mode is locked.");
  }
}

/** Titles as you should see them (merged series under their main name). */
export const shown = <T extends { title: string }>(rows: T[]): T[] => rows.map((r) => ({ ...r, title: displayTitle(r.title) }));
