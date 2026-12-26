import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { chosenTagsFrom, normalizeTitle } from "./search.js";

export interface LibraryEntry {
  mangaId: number;
  sourceId: string;
  sourceName: string | null;
  title: string;
  addedAt: string;
  /** From an 18+ source; hidden unless 18+ mode is unlocked. */
  adult: boolean;
}

export interface Progress {
  mangaId: number;
  chapterId: number;
  chapterNumber: number;
  chapterName: string;
  /** Which page of the chapter you were on (0-based) and how far down it (0 to 1). */
  pageIndex: number;
  pageOffset: number;
  /** How many pages that chapter has (null: not known yet). */
  pageCount: number | null;
  updatedAt: string;
}

export interface ProgressInput {
  chapterId: number;
  chapterNumber: number;
  chapterName: string;
  pageIndex: number;
  pageOffset: number;
  /** True once the end of the chapter has been reached. */
  finished?: boolean;
  /** How many pages the chapter has. */
  pageCount?: number;
}

/** Where you are in a series that's one chapter long. `of` is null until its number of pages is known. */
export interface PagePlace {
  read: boolean;
  page: number;
  of: number | null;
}

export interface LibraryItem extends LibraryEntry {
  progress: Progress | null;
  latestNumber: number | null;
  /** For a started series with a single chapter: how far through its pages you are (chapters say nothing there). */
  pages: PagePlace | null;
  chapterCount: number;
  /** The furthest chapter number you've finished (any source), which can be ahead of your saved place. */
  readThrough: number | null;
  /** The chapter you're partway through; null once you've finished it or read past it (the next unread one is up then). */
  openChapterId: number | null;
  /** Chapters newer than the last one you finished; null if the chapter list hasn't been loaded yet. */
  unread: number | null;
  /** Library categories (shelves) this series is on. */
  categories: number[];
  /** The source's genres, once known. */
  genres: string[];
  /** When a check last found a new chapter of this series, on any source; null if none has yet. */
  updatedAt: string | null;
}

/** A library entry as stored, with its shelves, so removing it can be undone. */
export interface LibrarySnapshot {
  row: Record<string, string | number | null>;
  shelves: number[];
}

export interface HistoryRow {
  mangaId: number;
  title: string;
  sourceName: string | null;
  adult: boolean;
  inLibrary: boolean;
  progress: Progress;
}

export interface Category {
  id: number;
  name: string;
  count: number;
}

export interface SwitchOffer {
  mangaId: number;
  toMangaId: number;
  toSourceId: string;
  toSourceName: string | null;
  toLatest: number;
  fromLatest: number;
  /**
   * ahead: the same version is further along elsewhere. other-version: only another version (say,
   * Censored) has the newer chapters. back: the version you prefer has caught up with where you are.
   */
  kind?: "ahead" | "other-version" | "back";
  /** The version label of the listing it would move to. */
  toVersion?: string | null;
}

export interface AnilistMeta {
  anilistId: number | null;
  score: number | null;
  popularity: number | null;
  /** Wide banner art, when AniList has one. */
  banner?: string | null;
  /** AniList flags it as adult (null: not known yet). */
  adult?: boolean | null;
}

export interface UpdateRow {
  mangaId: number;
  title: string;
  sourceName: string | null;
  adult: boolean;
  latestNumber: number;
  newCount: number;
  caughtUp: boolean;
  detectedAt: string;
  /** Found on another source of the series; the chapter isn't on the library's source yet. */
  elsewhere?: boolean;
  /** You've read this chapter (on any source of the series). */
  read?: boolean;
  /** The series' library listing now has this chapter itself. */
  onYourSource?: boolean;
}

export interface DownloadRow {
  chapterId: number;
  mangaId: number;
  mangaTitle: string;
  sourceName: string | null;
  adult: boolean;
  chapterName: string;
  chapterNumber: number;
  status: "queued" | "downloading" | "done" | "failed";
  pages: number;
  bytes: number;
  error: string | null;
  /** How many times in a row it has failed. */
  attempts: number;
  /** Waiting to be tried again: not before this time. */
  retryAt: string | null;
}

function toDownload(r: Record<string, unknown>): DownloadRow {
  return {
    chapterId: r.chapter_id as number,
    mangaId: r.manga_id as number,
    mangaTitle: r.manga_title as string,
    sourceName: (r.source_name as string | null) ?? null,
    adult: r.adult === 1,
    chapterName: r.chapter_name as string,
    chapterNumber: r.chapter_number as number,
    status: r.status as DownloadRow["status"],
    pages: r.pages as number,
    bytes: r.bytes as number,
    error: (r.error as string | null) ?? null,
    attempts: r.attempts as number,
    retryAt: (r.retry_at as string | null) ?? null,
  };
}

export interface TrackerLink {
  mediaId: number;
  title: string;
  /** Highest chapter already pushed to the tracker, so it only ever moves forward. */
  syncedProgress: number;
}

export interface SourceHealth {
  sourceId: string;
  name: string;
  okCount: number;
  failCount: number;
  avgMs: number | null;
  lastOk: string | null;
  lastFail: string | null;
  lastError: string | null;
}

/**
 * Saved in the database (`user_version`), so a backup from a newer Sapphire isn't restored into an older one.
 * Raise it when a change to the tables would make an older version misread them; a new table or column doesn't.
 */
export const SCHEMA_VERSION = 1;

/** A deleted shelf, kept for Undo. */
export interface CategorySnapshot {
  id: number;
  name: string;
  position: number;
  members: number[];
}

export interface CollectionItem {
  mangaId: number;
  title: string;
  sourceId: string;
  sourceName: string;
  label: string;
  pos: number | null;
}

/** Everything Sapphire remembers, in one SQLite file on the NAS volume. */
export class Store {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL");
    // With WAL on, NORMAL can't damage the file; a power cut may only lose the last moments of changes. It saves
    // waiting for the disk on every small write (page turns, tags, source health).
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS library (
        manga_id INTEGER PRIMARY KEY,
        source_id TEXT NOT NULL,
        source_name TEXT,
        title TEXT NOT NULL,
        added_at TEXT NOT NULL,
        chapter_numbers TEXT NOT NULL DEFAULT '[]',
        checked_at TEXT
      );
      CREATE TABLE IF NOT EXISTS progress (
        manga_id INTEGER PRIMARY KEY,
        chapter_id INTEGER NOT NULL,
        chapter_number REAL NOT NULL,
        chapter_name TEXT NOT NULL,
        page_index INTEGER NOT NULL,
        page_offset REAL NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS downloads (
        chapter_id INTEGER PRIMARY KEY,
        manga_id INTEGER NOT NULL,
        manga_title TEXT NOT NULL,
        source_name TEXT,
        adult INTEGER NOT NULL DEFAULT 0,
        chapter_name TEXT NOT NULL,
        chapter_number REAL NOT NULL,
        status TEXT NOT NULL,
        pages INTEGER NOT NULL DEFAULT 0,
        bytes INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS updates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        manga_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        source_name TEXT,
        adult INTEGER NOT NULL DEFAULT 0,
        latest_number REAL NOT NULL,
        new_count INTEGER NOT NULL,
        caught_up INTEGER NOT NULL,
        detected_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tracker_links (
        manga_id INTEGER NOT NULL,
        service TEXT NOT NULL,
        media_id INTEGER NOT NULL,
        media_title TEXT NOT NULL,
        synced_progress INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (manga_id, service)
      );
      CREATE TABLE IF NOT EXISTS source_health (
        source_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        ok_count INTEGER NOT NULL DEFAULT 0,
        fail_count INTEGER NOT NULL DEFAULT 0,
        avg_ms REAL,
        last_ok TEXT,
        last_fail TEXT,
        last_error TEXT
      );
      CREATE TABLE IF NOT EXISTS chapters_read (
        manga_id INTEGER NOT NULL,
        chapter_id INTEGER NOT NULL,
        read_at TEXT NOT NULL,
        PRIMARY KEY (manga_id, chapter_id)
      );
    `);
    // Added after the first release; older databases get the column on startup.
    for (const column of ["genres TEXT NOT NULL DEFAULT '[]'", "adult INTEGER NOT NULL DEFAULT 0"]) {
      try {
        this.db.exec(`ALTER TABLE library ADD COLUMN ${column}`);
      } catch {
        /* column already exists */
      }
    }
    // Failed downloads try again by themselves: how often so far, and when next.
    for (const column of ["attempts INTEGER NOT NULL DEFAULT 0", "retry_at TEXT"]) {
      try {
        this.db.exec(`ALTER TABLE downloads ADD COLUMN ${column}`);
      } catch {
        // Already there.
      }
    }
    this.db.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    // Title and source of every series opened, so History can list series that aren't in the library.
    this.db.exec("CREATE TABLE IF NOT EXISTS series_meta (manga_id INTEGER PRIMARY KEY, title TEXT NOT NULL, source_name TEXT, adult INTEGER NOT NULL DEFAULT 0)");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS library_categories (manga_id INTEGER NOT NULL, category_id INTEGER NOT NULL, PRIMARY KEY (manga_id, category_id));
      CREATE TABLE IF NOT EXISTS switch_offers (
        manga_id INTEGER PRIMARY KEY, to_manga_id INTEGER NOT NULL, to_source_id TEXT NOT NULL, to_source_name TEXT,
        to_latest REAL NOT NULL, from_latest REAL NOT NULL, created_at TEXT NOT NULL, dismissed_latest REAL
      );
      CREATE TABLE IF NOT EXISTS anilist_meta (title_key TEXT PRIMARY KEY, anilist_id INTEGER, score INTEGER, popularity INTEGER, fetched_at TEXT NOT NULL);
    `);
    // An update found on another source of a library series (the chapter isn't on yours yet).
    try {
      this.db.exec("ALTER TABLE updates ADD COLUMN elsewhere INTEGER NOT NULL DEFAULT 0");
    } catch {
      // Already there.
    }
    // Banner art came later: add the column and ask AniList again so existing entries get theirs.
    try {
      this.db.exec("ALTER TABLE anilist_meta ADD COLUMN banner TEXT");
      this.db.exec("UPDATE anilist_meta SET fetched_at = '1970-01-01T00:00:00.000Z'");
    } catch {
      /* column already exists */
    }
    try {
      this.db.exec("ALTER TABLE anilist_meta ADD COLUMN is_adult INTEGER");
      this.db.exec("UPDATE anilist_meta SET fetched_at = '1970-01-01T00:00:00.000Z' WHERE anilist_id IS NOT NULL");
    } catch {
      /* column already exists */
    }
    // What each series turned out to be (adult or not), and how we know, so a series is only checked once.
    this.db.exec("CREATE TABLE IF NOT EXISTS series_adult (manga_id INTEGER PRIMARY KEY, adult INTEGER NOT NULL, basis TEXT NOT NULL, checked_at TEXT NOT NULL)");
    // MangaUpdates' rating, the fallback for series AniList doesn't know.
    this.db.exec("CREATE TABLE IF NOT EXISTS mu_meta (title_key TEXT PRIMARY KEY, series_id INTEGER, score REAL, fetched_at TEXT NOT NULL)");
    // Tags of every series Sapphire has looked at, so it can tell common tags from telling ones.
    // Which chapter numbers of a series (by normalised title) have been read on any source, so another source of the same series starts out with them marked.
    this.db.exec("CREATE TABLE IF NOT EXISTS read_numbers (title_key TEXT NOT NULL, chapter_number REAL NOT NULL, read_at TEXT NOT NULL, PRIMARY KEY (title_key, chapter_number))");
    // Series you liked (♥): a strong signal for recommendations, whether or not they're in the library.
    // Titles you marked 18+ yourself (by normalized title, so every source of the series counts).
    this.db.exec("CREATE TABLE IF NOT EXISTS adult_override (title_key TEXT PRIMARY KEY, title TEXT NOT NULL, at TEXT NOT NULL)");
    // 1: you marked it 18+; 0: you marked it not 18+ (for a title on an 18+ or mixed source that isn't).
    try {
      this.db.exec("ALTER TABLE adult_override ADD COLUMN adult INTEGER NOT NULL DEFAULT 1");
    } catch {
      // Already there.
    }
    // Titles you merged: each alias counts as the same series as its canonical title (see search.ts).
    this.db.exec("CREATE TABLE IF NOT EXISTS title_alias (alias_key TEXT PRIMARY KEY, alias_title TEXT NOT NULL, canon_key TEXT NOT NULL, canon_title TEXT NOT NULL, at TEXT NOT NULL)");
    for (const column of ["alias_manga_id INTEGER", "canon_manga_id INTEGER"]) {
      try {
        this.db.exec(`ALTER TABLE title_alias ADD COLUMN ${column}`);
      } catch {
        // Already there.
      }
    }
    try {
      // How many pages your place's chapter has (null: saved before this was kept).
      this.db.exec("ALTER TABLE progress ADD COLUMN page_count INTEGER");
    } catch {
      // already there
    }
    // Which listing a merged series is shown as (name and cover). Only for display: matching always uses canon_key.
    this.db.exec("CREATE TABLE IF NOT EXISTS title_primary (canon_key TEXT PRIMARY KEY, title TEXT NOT NULL, manga_id INTEGER)");
    try {
      // Which listing's description a merged series shows (null: the opened series' own).
      this.db.exec("ALTER TABLE title_primary ADD COLUMN desc_manga_id INTEGER");
    } catch {
      // already there
    }
    try {
      // Which listing's tags a merged series has (null: each listing's own).
      this.db.exec("ALTER TABLE title_primary ADD COLUMN tags_manga_id INTEGER");
    } catch {
      // already there
    }
    this.db.exec("CREATE TABLE IF NOT EXISTS likes (manga_id INTEGER PRIMARY KEY, title TEXT NOT NULL, adult INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL)");
    // Series marked "Not interested" in recommendations: never suggested again, and their tags count against.
    this.db.exec("CREATE TABLE IF NOT EXISTS not_interested (manga_id INTEGER PRIMARY KEY, title TEXT NOT NULL, title_key TEXT NOT NULL, adult INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL)");
    this.db.exec("CREATE TABLE IF NOT EXISTS series_tags (manga_id INTEGER PRIMARY KEY, tags TEXT NOT NULL, seen_at TEXT NOT NULL)");
    // Listings found together as "Also on" for a series, so each one lists the others even when a site's
    // own search can't find them by the other sites' name.
    this.db.exec("CREATE TABLE IF NOT EXISTS seen_listings (manga_id INTEGER PRIMARY KEY, group_key TEXT NOT NULL, title TEXT NOT NULL, source_id TEXT NOT NULL, source_name TEXT NOT NULL, at TEXT NOT NULL)");
    this.db.exec("CREATE INDEX IF NOT EXISTS seen_listings_key ON seen_listings (group_key)");
    // Version labels (Uncensored, Censored, Colored…) on single listings, and the version you prefer per series.
    this.db.exec("CREATE TABLE IF NOT EXISTS listing_versions (manga_id INTEGER PRIMARY KEY, label TEXT NOT NULL)");
    this.db.exec("CREATE TABLE IF NOT EXISTS version_prefs (canon_key TEXT PRIMARY KEY, label TEXT NOT NULL)");
    for (const column of ["to_version TEXT", "kind TEXT"]) {
      try {
        this.db.exec(`ALTER TABLE switch_offers ADD COLUMN ${column}`);
      } catch {
        // already there
      }
    }
    // Finished "For you" answers, one per kind and page, so they survive restarts and aren't recomputed needlessly.
    // Passkeys (Face ID etc.) that can turn on 18+ mode: public keys only.
    this.db.exec("CREATE TABLE IF NOT EXISTS adult_passkeys (id TEXT PRIMARY KEY, public_key BLOB NOT NULL, counter INTEGER NOT NULL DEFAULT 0, transports TEXT NOT NULL DEFAULT '[]', name TEXT NOT NULL, created_at TEXT NOT NULL)");
    // Merge suggestions you said were different series (pair key: the two title keys, sorted, joined by "|").
    this.db.exec("CREATE TABLE IF NOT EXISTS merge_dismissed (pair TEXT PRIMARY KEY, at TEXT NOT NULL)");
    // Which MangaBaka entry a series is (per title key), with its tags and content rating; mb_id null = not found.
    this.db.exec("CREATE TABLE IF NOT EXISTS mb_links (title_key TEXT PRIMARY KEY, mb_id INTEGER, manual INTEGER NOT NULL DEFAULT 0, data TEXT, fetched_at TEXT NOT NULL)");
    // The first release read the wrong API version and recorded every lookup as "not found": forget those once.
    if (this.getSetting("mb_links_v") !== "2") {
      this.db.exec("DELETE FROM mb_links WHERE mb_id IS NULL");
      this.setSetting("mb_links_v", "2");
    }
    if ((this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version < SCHEMA_VERSION) this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    this.db.exec("CREATE TABLE IF NOT EXISTS rec_cache (kind TEXT NOT NULL, adult INTEGER NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY (kind, adult))");
    // Doujin collections: separately listed works that are parts of one series. A listing left out by hand stays as
    // 'out', so it isn't found again; `edited` ones keep your name, order and labels (`pos`) when new parts turn up.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS collections (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, creators TEXT NOT NULL DEFAULT '[]', edited INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS collection_items (collection_id INTEGER NOT NULL, manga_id INTEGER NOT NULL, title TEXT NOT NULL, source_id TEXT NOT NULL, source_name TEXT NOT NULL, label TEXT NOT NULL, pos INTEGER, state TEXT NOT NULL DEFAULT 'in', PRIMARY KEY (collection_id, manga_id));
      CREATE INDEX IF NOT EXISTS collection_items_manga ON collection_items (manga_id);
      CREATE TABLE IF NOT EXISTS collection_checks (manga_id INTEGER PRIMARY KEY, next_at INTEGER NOT NULL);
    `);
  }

  private inTransaction = false;
  /**
   * Runs several writes as one: all of them land or none do, and the disk is only written once. Calls inside
   * another one join it. `job` must not wait on anything (no promises), or other requests' writes would join in.
   */
  transaction<T>(job: () => T): T {
    if (this.inTransaction) return job();
    this.db.exec("BEGIN IMMEDIATE");
    this.inTransaction = true;
    try {
      const out = job();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // SQLite already undid it (a full disk, say).
      }
      throw err;
    } finally {
      this.inTransaction = false;
    }
  }

  rememberListings(groupKey: string, listings: { mangaId: number; title: string; sourceId: string; sourceName: string }[]): void {
    const put = this.db.prepare(
      "INSERT INTO seen_listings (manga_id, group_key, title, source_id, source_name, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(manga_id) DO UPDATE SET group_key = excluded.group_key, title = excluded.title, source_id = excluded.source_id, source_name = excluded.source_name, at = excluded.at",
    );
    const now = new Date().toISOString();
    this.transaction(() => {
      for (const l of listings) put.run(l.mangaId, groupKey, l.title, l.sourceId, l.sourceName, now);
    });
  }
  /** Listings seen before under these group keys (any of a merged series' keys). */
  seenListings(groupKeys: string[]): { mangaId: number; title: string; sourceId: string; sourceName: string; groupKey: string }[] {
    if (groupKeys.length === 0) return [];
    return this.db
      .prepare(`SELECT manga_id AS mangaId, title, source_id AS sourceId, source_name AS sourceName, group_key AS groupKey FROM seen_listings WHERE group_key IN (${groupKeys.map(() => "?").join(",")})`)
      .all(...groupKeys) as { mangaId: number; title: string; sourceId: string; sourceName: string; groupKey: string }[];
  }

  // ---- Doujin collections ----
  /** The collection this listing is in, if any. */
  collectionOf(mangaId: number): number | null {
    const r = this.db.prepare("SELECT collection_id AS id FROM collection_items WHERE manga_id = ? AND state = 'in' ORDER BY collection_id LIMIT 1").get(mangaId) as { id: number } | undefined;
    return r?.id ?? null;
  }
  collection(id: number): { id: number; name: string; creators: string[]; edited: boolean; items: CollectionItem[]; out: CollectionItem[] } | null {
    const c = this.db.prepare("SELECT id, name, creators, edited FROM collections WHERE id = ?").get(id) as { id: number; name: string; creators: string; edited: number } | undefined;
    if (!c) return null;
    const rows = this.db
      .prepare("SELECT manga_id AS mangaId, title, source_id AS sourceId, source_name AS sourceName, label, pos, state FROM collection_items WHERE collection_id = ? ORDER BY rowid")
      .all(id) as unknown as (CollectionItem & { state: string })[];
    const pick = (state: string) => rows.filter((r) => r.state === state).map(({ state: _, ...r }) => r);
    return { id: c.id, name: c.name, creators: JSON.parse(c.creators) as string[], edited: c.edited === 1, items: pick("in"), out: pick("out") };
  }
  /** Writes a whole collection (a new one when `id` is null) and returns its id. A listing is in one collection at a time. */
  saveCollection(c: { id: number | null; name: string; creators: string[]; edited: boolean; items: CollectionItem[]; out: CollectionItem[] }): number {
    return this.transaction(() => {
      let id = c.id;
      if (id === null) id = Number(this.db.prepare("INSERT INTO collections (name, creators, edited) VALUES (?, ?, ?)").run(c.name, JSON.stringify(c.creators), c.edited ? 1 : 0).lastInsertRowid);
      else
        this.db
          .prepare("INSERT INTO collections (id, name, creators, edited) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, creators = excluded.creators, edited = excluded.edited")
          .run(id, c.name, JSON.stringify(c.creators), c.edited ? 1 : 0);
      this.db.prepare("DELETE FROM collection_items WHERE collection_id = ?").run(id);
      const elsewhere = this.db.prepare("DELETE FROM collection_items WHERE manga_id = ? AND state = 'in'");
      const add = this.db.prepare("INSERT OR IGNORE INTO collection_items (collection_id, manga_id, title, source_id, source_name, label, pos, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const i of c.items) {
        elsewhere.run(i.mangaId);
        add.run(id, i.mangaId, i.title, i.sourceId, i.sourceName, i.label, i.pos, "in");
      }
      for (const i of c.out) add.run(id, i.mangaId, i.title, i.sourceId, i.sourceName, i.label, null, "out");
      this.db.exec("DELETE FROM collections WHERE id NOT IN (SELECT collection_id FROM collection_items WHERE state = 'in')");
      this.db.exec("DELETE FROM collection_items WHERE collection_id NOT IN (SELECT id FROM collections)");
      return id;
    });
  }
  deleteCollection(id: number): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM collection_items WHERE collection_id = ?").run(id);
      this.db.prepare("DELETE FROM collections WHERE id = ?").run(id);
    });
  }
  /** Whether it's time to look for related entries of this listing (again). */
  collectionCheckDue(mangaId: number, now = Date.now()): boolean {
    const r = this.db.prepare("SELECT next_at AS at FROM collection_checks WHERE manga_id = ?").get(mangaId) as { at: number } | undefined;
    return !r || r.at <= now;
  }
  setCollectionCheck(mangaIds: number[], nextAt: number): void {
    const put = this.db.prepare("INSERT INTO collection_checks (manga_id, next_at) VALUES (?, ?) ON CONFLICT(manga_id) DO UPDATE SET next_at = excluded.next_at");
    this.transaction(() => mangaIds.forEach((id) => put.run(id, nextAt)));
  }
  /** Whether anything of this title was finished on any listing of it. */
  titleRead(title: string): boolean {
    return this.db.prepare("SELECT 1 FROM read_numbers WHERE title_key = ? LIMIT 1").get(normalizeTitle(title)) !== undefined;
  }

  versionOf(mangaId: number): string | null {
    const r = this.db.prepare("SELECT label FROM listing_versions WHERE manga_id = ?").get(mangaId) as { label: string } | undefined;
    return r?.label ?? null;
  }
  setVersion(mangaId: number, label: string | null): void {
    const clean = label?.trim().slice(0, 30) ?? "";
    if (!clean) this.db.prepare("DELETE FROM listing_versions WHERE manga_id = ?").run(mangaId);
    else this.db.prepare("INSERT INTO listing_versions (manga_id, label) VALUES (?, ?) ON CONFLICT(manga_id) DO UPDATE SET label = excluded.label").run(mangaId, clean);
  }
  /** The version you chose to prefer for a series (by its canonical key), if you chose one. */
  preferredVersion(canonKey: string): string | null {
    const r = this.db.prepare("SELECT label FROM version_prefs WHERE canon_key = ?").get(canonKey) as { label: string } | undefined;
    return r?.label ?? null;
  }
  setPreferredVersion(canonKey: string, label: string | null): void {
    const clean = label?.trim().slice(0, 30) ?? "";
    if (!clean) this.db.prepare("DELETE FROM version_prefs WHERE canon_key = ?").run(canonKey);
    else this.db.prepare("INSERT INTO version_prefs (canon_key, label) VALUES (?, ?) ON CONFLICT(canon_key) DO UPDATE SET label = excluded.label").run(canonKey, clean);
  }

  passkeys(): { id: string; publicKey: Buffer; counter: number; transports: string[]; name: string; createdAt: string }[] {
    const rows = this.db.prepare("SELECT id, public_key, counter, transports, name, created_at FROM adult_passkeys ORDER BY created_at").all() as { id: string; public_key: Uint8Array; counter: number; transports: string; name: string; created_at: string }[];
    return rows.map((r) => ({ id: r.id, publicKey: Buffer.from(r.public_key), counter: r.counter, transports: JSON.parse(r.transports) as string[], name: r.name, createdAt: r.created_at }));
  }
  addPasskey(p: { id: string; publicKey: Buffer; counter: number; transports: string[]; name: string }): void {
    this.db.prepare("INSERT OR REPLACE INTO adult_passkeys (id, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(p.id, p.publicKey, p.counter, JSON.stringify(p.transports), p.name, new Date().toISOString());
  }
  touchPasskey(id: string, counter: number): void {
    this.db.prepare("UPDATE adult_passkeys SET counter = ? WHERE id = ?").run(counter, id);
  }
  removePasskey(id: string): void {
    this.db.prepare("DELETE FROM adult_passkeys WHERE id = ?").run(id);
  }
  dismissedMerges(): Set<string> {
    return new Set((this.db.prepare("SELECT pair FROM merge_dismissed").all() as { pair: string }[]).map((r) => r.pair));
  }
  dismissMerge(pair: string): void {
    this.db.prepare("INSERT OR IGNORE INTO merge_dismissed (pair, at) VALUES (?, ?)").run(pair, new Date().toISOString());
  }
  /**
   * Every listing Sapphire has met: opened series (with whether they're 18+), library entries, and
   * listings seen side by side in "Also on". Newest knowledge per listing wins.
   */
  knownListings(): { mangaId: number; title: string; sourceName: string | null; adult: boolean }[] {
    const rows = this.db
      .prepare(
        `SELECT manga_id AS mangaId, title, source_name AS sourceName, adult FROM series_meta
         UNION ALL SELECT manga_id, title, source_name, NULL FROM library
         UNION ALL SELECT manga_id, title, source_name, NULL FROM seen_listings`,
      )
      .all() as { mangaId: number; title: string; sourceName: string | null; adult: number | null }[];
    const out = new Map<number, { mangaId: number; title: string; sourceName: string | null; adult: boolean }>();
    for (const r of rows) {
      const prev = out.get(r.mangaId);
      if (prev) {
        if (r.adult === 1) prev.adult = true;
        continue;
      }
      out.set(r.mangaId, { mangaId: r.mangaId, title: r.title, sourceName: r.sourceName, adult: r.adult === 1 });
    }
    return [...out.values()];
  }
  bakaLink(key: string): { mbId: number | null; manual: boolean; data: unknown; fetchedAt: string } | null {
    const r = this.db.prepare("SELECT mb_id AS mbId, manual, data, fetched_at AS fetchedAt FROM mb_links WHERE title_key = ?").get(key) as
      | { mbId: number | null; manual: number; data: string | null; fetchedAt: string }
      | undefined;
    if (!r) return null;
    let data: unknown = null;
    try {
      data = r.data ? JSON.parse(r.data) : null;
    } catch {
      data = null;
    }
    return { mbId: r.mbId, manual: r.manual === 1, data, fetchedAt: r.fetchedAt };
  }
  putBakaLink(key: string, mbId: number | null, manual: boolean, data: unknown): void {
    this.db
      .prepare("INSERT INTO mb_links (title_key, mb_id, manual, data, fetched_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(title_key) DO UPDATE SET mb_id = excluded.mb_id, manual = excluded.manual, data = excluded.data, fetched_at = excluded.fetched_at")
      .run(key, mbId, manual ? 1 : 0, data == null ? null : JSON.stringify(data), new Date().toISOString());
  }
  clearBakaLink(key: string): void {
    this.db.prepare("DELETE FROM mb_links WHERE title_key = ?").run(key);
  }
  recCacheGet(kind: string, adult: boolean): { key: string; at: number; value: unknown } | null {
    const r = this.db.prepare("SELECT key, at, value FROM rec_cache WHERE kind = ? AND adult = ?").get(kind, adult ? 1 : 0) as { key: string; at: number; value: string } | undefined;
    if (!r) return null;
    try {
      return { key: r.key, at: r.at, value: JSON.parse(r.value) };
    } catch {
      return null;
    }
  }
  recCacheSet(kind: string, adult: boolean, key: string, at: number, value: unknown): void {
    this.db
      .prepare("INSERT INTO rec_cache (kind, adult, key, at, value) VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, adult) DO UPDATE SET key = excluded.key, at = excluded.at, value = excluded.value")
      .run(kind, adult ? 1 : 0, key, at, JSON.stringify(value));
  }
  recCacheClear(): void {
    this.db.exec("DELETE FROM rec_cache");
  }

  recordSeriesMeta(mangaId: number, title: string, sourceName: string | null, adult: boolean): void {
    this.db
      .prepare("INSERT INTO series_meta (manga_id, title, source_name, adult) VALUES (?, ?, ?, ?) ON CONFLICT(manga_id) DO UPDATE SET title = excluded.title, source_name = excluded.source_name, adult = excluded.adult")
      .run(mangaId, title, sourceName, adult ? 1 : 0);
  }

  /** The title a series was last seen under (series page or library), if known. */
  knownTitle(mangaId: number): string | null {
    const row = (this.db.prepare("SELECT title FROM series_meta WHERE manga_id = ?").get(mangaId) ??
      this.db.prepare("SELECT title FROM library WHERE manga_id = ?").get(mangaId)) as { title: string } | undefined;
    return row?.title ?? null;
  }

  private readKey(mangaId: number): string | null {
    const row = (this.db.prepare("SELECT title FROM series_meta WHERE manga_id = ?").get(mangaId) ??
      this.db.prepare("SELECT title FROM library WHERE manga_id = ?").get(mangaId)) as { title: string } | undefined;
    return row ? normalizeTitle(row.title) || null : null;
  }

  /** Remembers (or forgets) that these chapter numbers of this series are read, whichever source they were read on. */
  recordReadNumbers(mangaId: number, numbers: number[], read: boolean): void {
    const key = this.readKey(mangaId);
    if (!key) return;
    const now = new Date().toISOString();
    const add = this.db.prepare("INSERT OR IGNORE INTO read_numbers (title_key, chapter_number, read_at) VALUES (?, ?, ?)");
    const del = this.db.prepare("DELETE FROM read_numbers WHERE title_key = ? AND chapter_number = ?");
    this.transaction(() => {
      for (const n of numbers) if (n >= 0) (read ? add.run(key, n, now) : del.run(key, n));
    });
  }

  /** The chapter numbers of this series that are read, whichever source they were read on. */
  readNumbersOf(mangaId: number): Set<number> {
    const key = this.readKey(mangaId);
    if (!key) return new Set();
    return new Set((this.db.prepare("SELECT chapter_number FROM read_numbers WHERE title_key = ?").all(key) as { chapter_number: number }[]).map((r) => r.chapter_number));
  }

  /** Points your place at the chapter's new id, keeping the page and the time you last read. */
  moveProgressTo(mangaId: number, chapterId: number): void {
    this.db.prepare("UPDATE progress SET chapter_id = ? WHERE manga_id = ?").run(chapterId, mangaId);
  }

  /** Fills in how many pages your place's chapter has, once that's known. */
  setPlacePages(chapterId: number, pageCount: number): void {
    this.db.prepare("UPDATE progress SET page_count = ? WHERE chapter_id = ?").run(pageCount, chapterId);
  }

  /** The series whose saved place is this chapter, if any. */
  progressAt(chapterId: number): Progress | null {
    const row = this.db.prepare("SELECT * FROM progress WHERE chapter_id = ?").get(chapterId) as Record<string, unknown> | undefined;
    return row ? toProgress(row) : null;
  }

  /**
   * Marks the chapters of this source that were already read on another source of the same series
   * (same title, same chapter number). Returns the chapters it newly marked.
   */
  applyReadFromOtherSources(mangaId: number, chapters: { id: number; chapterNumber: number; name: string }[]): { id: number; chapterNumber: number; name: string }[] {
    const readNums = this.readNumbersOf(mangaId);
    if (readNums.size === 0) return [];
    const have = new Set(this.readChapterIds(mangaId));
    const fresh = chapters.filter((c) => c.chapterNumber >= 0 && readNums.has(c.chapterNumber) && !have.has(c.id));
    this.setChaptersRead(mangaId, fresh.map((c) => c.id), true);
    return fresh;
  }

  /** Every series you've read, most recent first, with where you are in it. */
  history(includeAdult = false, limit = 200): HistoryRow[] {
    const rows = this.db
      .prepare(
        `SELECT p.*, COALESCE(l.title, m.title) AS title, COALESCE(l.source_name, m.source_name) AS source_name,
                COALESCE(l.adult, m.adult, 0) AS adult, l.manga_id IS NOT NULL AS in_library
         FROM progress p
         LEFT JOIN library l ON l.manga_id = p.manga_id
         LEFT JOIN series_meta m ON m.manga_id = p.manga_id
         WHERE COALESCE(l.title, m.title) IS NOT NULL ${includeAdult ? "" : "AND COALESCE(l.adult, m.adult, 0) = 0"}
         ORDER BY p.updated_at DESC LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      mangaId: r.manga_id as number,
      title: r.title as string,
      sourceName: (r.source_name as string | null) ?? null,
      adult: r.adult === 1,
      inLibrary: r.in_library === 1,
      progress: toProgress(r),
    }));
  }

  removeHistory(mangaId: number): void {
    this.db.prepare("DELETE FROM progress WHERE manga_id = ?").run(mangaId);
  }

  categories(includeAdult = false): Category[] {
    return (
      this.db
        .prepare(
          `SELECT c.id, c.name, COUNT(l.manga_id) AS count FROM categories c
           LEFT JOIN library_categories lc ON lc.category_id = c.id
           LEFT JOIN library l ON l.manga_id = lc.manga_id ${includeAdult ? "" : "AND l.adult = 0"}
           GROUP BY c.id ORDER BY c.position, c.id`,
        )
        .all() as { id: number; name: string; count: number }[]
    ).map((c) => ({ id: c.id, name: c.name, count: c.count }));
  }

  createCategory(name: string): number {
    const pos = (this.db.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS p FROM categories").get() as { p: number }).p;
    return Number(this.db.prepare("INSERT INTO categories (name, position) VALUES (?, ?)").run(name, pos).lastInsertRowid);
  }

  renameCategory(id: number, name: string): void {
    this.db.prepare("UPDATE categories SET name = ? WHERE id = ?").run(name, id);
  }

  deleteCategory(id: number): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM library_categories WHERE category_id = ?").run(id);
      this.db.prepare("DELETE FROM categories WHERE id = ?").run(id);
    });
  }

  /** Deletes a shelf and returns what `restoreCategory` needs to put it back. Null if it's already gone. */
  takeCategory(id: number): CategorySnapshot | null {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT name, position FROM categories WHERE id = ?").get(id) as { name: string; position: number } | undefined;
      if (!row) return null;
      const members = (this.db.prepare("SELECT manga_id FROM library_categories WHERE category_id = ?").all(id) as { manga_id: number }[]).map((r) => r.manga_id);
      this.deleteCategory(id);
      return { id, name: row.name, position: row.position, members };
    });
  }

  /** The shelf as it was: same id, name and place, with the series that are still in the library. */
  restoreCategory(c: CategorySnapshot): void {
    this.transaction(() => {
      this.db.prepare("INSERT OR IGNORE INTO categories (id, name, position) VALUES (?, ?, ?)").run(c.id, c.name, c.position);
      const add = this.db.prepare("INSERT OR IGNORE INTO library_categories (manga_id, category_id) SELECT manga_id, ? FROM library WHERE manga_id = ?");
      for (const mangaId of c.members) add.run(c.id, mangaId);
    });
  }

  setSeriesCategories(mangaId: number, ids: number[]): void {
    const add = this.db.prepare("INSERT OR IGNORE INTO library_categories (manga_id, category_id) SELECT ?, id FROM categories WHERE id = ?");
    this.transaction(() => {
      this.db.prepare("DELETE FROM library_categories WHERE manga_id = ?").run(mangaId);
      for (const id of ids) add.run(mangaId, id);
    });
  }

  seriesCategories(mangaId: number): number[] {
    return (this.db.prepare("SELECT category_id FROM library_categories WHERE manga_id = ?").all(mangaId) as { category_id: number }[]).map((r) => r.category_id);
  }

  anilistMeta(keys: string[]): Map<string, AnilistMeta & { fetchedAt: string }> {
    const get = this.db.prepare("SELECT * FROM anilist_meta WHERE title_key = ?");
    const out = new Map<string, AnilistMeta & { fetchedAt: string }>();
    for (const k of keys) {
      const r = get.get(k) as Record<string, unknown> | undefined;
      if (r) out.set(k, { anilistId: (r.anilist_id as number | null) ?? null, score: (r.score as number | null) ?? null, popularity: (r.popularity as number | null) ?? null, banner: (r.banner as string | null) ?? null, adult: r.is_adult == null ? null : r.is_adult === 1, fetchedAt: r.fetched_at as string });
    }
    return out;
  }

  muMeta(keys: string[]): Map<string, { seriesId: number | null; score: number | null; fetchedAt: string }> {
    const get = this.db.prepare("SELECT * FROM mu_meta WHERE title_key = ?");
    const out = new Map<string, { seriesId: number | null; score: number | null; fetchedAt: string }>();
    for (const k of keys) {
      const r = get.get(k) as Record<string, unknown> | undefined;
      if (r) out.set(k, { seriesId: (r.series_id as number | null) ?? null, score: (r.score as number | null) ?? null, fetchedAt: r.fetched_at as string });
    }
    return out;
  }

  putMuMeta(key: string, seriesId: number | null, score: number | null): void {
    this.db
      .prepare(
        `INSERT INTO mu_meta (title_key, series_id, score, fetched_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(title_key) DO UPDATE SET series_id = excluded.series_id, score = excluded.score, fetched_at = excluded.fetched_at`,
      )
      .run(key, seriesId, score, new Date().toISOString());
  }

  putAnilistMeta(key: string, m: AnilistMeta): void {
    this.db
      .prepare(
        `INSERT INTO anilist_meta (title_key, anilist_id, score, popularity, banner, is_adult, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(title_key) DO UPDATE SET anilist_id = excluded.anilist_id, score = excluded.score, popularity = excluded.popularity,
           banner = excluded.banner, is_adult = excluded.is_adult, fetched_at = excluded.fetched_at`,
      )
      .run(key, m.anilistId, m.score, m.popularity, m.banner ?? null, m.adult == null ? null : m.adult ? 1 : 0, new Date().toISOString());
  }

  /** Your own call on a title: true (18+), false (not 18+), or null (go by its source). */
  adultMark(title: string): boolean | null {
    const key = normalizeTitle(title);
    if (!key) return null;
    const r = this.db.prepare("SELECT adult FROM adult_override WHERE title_key = ?").get(key) as { adult: number } | undefined;
    return r ? r.adult === 1 : null;
  }

  /** True when you marked this title 18+ yourself. */
  adultMarked(title: string): boolean {
    return this.adultMark(title) === true;
  }

  /** Titles you marked 18+, as normalized keys. */
  adultMarkedKeys(): Set<string> {
    const rows = this.db.prepare("SELECT title_key FROM adult_override WHERE adult = 1").all() as { title_key: string }[];
    return new Set(rows.map((r) => r.title_key));
  }

  /** Titles you marked not 18+, as normalized keys. */
  safeMarkedKeys(): Set<string> {
    const rows = this.db.prepare("SELECT title_key FROM adult_override WHERE adult = 0").all() as { title_key: string }[];
    return new Set(rows.map((r) => r.title_key));
  }

  /**
   * Marks a title 18+ (true), not 18+ (false), or clears your mark (null), across the app: every place
   * that remembers whether a series is adult (library, history, likes, downloads, updates,
   * not-interested, the adult check) is updated for every source of it, so it moves to the right side.
   * `sourceAdult` says whether a source (by id or name) is an 18+ one, for when a mark is cleared.
   */
  setAdultMark(title: string, mark: boolean | null, sourceAdult: (source: { id?: string | null; name?: string | null }) => boolean = () => false): void {
    this.transaction(() => this.applyAdultMark(title, mark, sourceAdult));
  }

  private applyAdultMark(title: string, mark: boolean | null, sourceAdult: (source: { id?: string | null; name?: string | null }) => boolean): void {
    const key = normalizeTitle(title);
    if (!key) return;
    const before = this.adultMark(title);
    if (mark === null) {
      this.db.prepare("DELETE FROM adult_override WHERE title_key = ?").run(key);
    } else {
      this.db
        .prepare("INSERT INTO adult_override (title_key, title, at, adult) VALUES (?, ?, ?, ?) ON CONFLICT(title_key) DO UPDATE SET at = excluded.at, adult = excluded.adult")
        .run(key, title, new Date().toISOString(), mark ? 1 : 0);
    }
    // With the mark gone, each row goes back to what its source says; rows that don't record a
    // source go back to the opposite of the mark that's being cleared.
    const flagFor = (src: { id?: string | null; name?: string | null } | null) =>
      mark !== null ? (mark ? 1 : 0) : src && (src.id || src.name) ? (sourceAdult(src) ? 1 : 0) : before === false ? 1 : 0;
    const ids = new Set<number>();
    const tables: { table: string; idCol: string; titleCol: string; srcId?: string; srcName?: string }[] = [
      { table: "library", idCol: "manga_id", titleCol: "title", srcId: "source_id", srcName: "source_name" },
      { table: "series_meta", idCol: "manga_id", titleCol: "title", srcName: "source_name" },
      { table: "likes", idCol: "manga_id", titleCol: "title" },
      { table: "not_interested", idCol: "manga_id", titleCol: "title" },
      { table: "downloads", idCol: "chapter_id", titleCol: "manga_title", srcName: "source_name" },
      { table: "updates", idCol: "id", titleCol: "title", srcName: "source_name" },
    ];
    for (const t of tables) {
      try {
        const cols = [`${t.idCol} AS id`, `${t.titleCol} AS title`, t.srcId ? `${t.srcId} AS srcId` : "NULL AS srcId", t.srcName ? `${t.srcName} AS srcName` : "NULL AS srcName"];
        const rows = this.db.prepare(`SELECT ${cols.join(", ")} FROM ${t.table}`).all() as { id: number; title: string; srcId: string | null; srcName: string | null }[];
        const set = this.db.prepare(`UPDATE ${t.table} SET adult = ? WHERE ${t.idCol} = ?`);
        for (const r of rows) {
          if (normalizeTitle(r.title) !== key) continue;
          set.run(flagFor(r.srcId || r.srcName ? { id: r.srcId, name: r.srcName } : null), r.id);
          if (t.table === "library" || t.table === "series_meta") ids.add(r.id);
        }
      } catch {
        // A table without that column on an old database: nothing to update there.
      }
    }
    for (const id of ids) {
      if (mark !== null) this.putSeriesAdult(id, mark, "manual");
      else this.db.prepare("DELETE FROM series_adult WHERE manga_id = ?").run(id);
    }
  }

  /** Kept for callers that only mark 18+ on and off. */
  setAdultMarked(title: string, on: boolean): void {
    this.setAdultMark(title, on ? true : null);
  }

  // ---- Merged titles ----------------------------------------------------------------------------
  /** Every merge, as alias key -> canonical key. */
  titleAliases(): Map<string, string> {
    const rows = this.db.prepare("SELECT alias_key, canon_key FROM title_alias").all() as { alias_key: string; canon_key: string }[];
    return new Map(rows.map((r) => [r.alias_key, r.canon_key]));
  }

  /** The other names merged with this canonical key (as they were written). */
  mergedNames(canonKey: string): { key: string; title: string; mangaId: number | null }[] {
    const rows = this.db.prepare("SELECT alias_key, alias_title, alias_manga_id FROM title_alias WHERE canon_key = ? ORDER BY at").all(canonKey) as {
      alias_key: string;
      alias_title: string;
      alias_manga_id: number | null;
    }[];
    return rows.map((r) => ({ key: r.alias_key, title: r.alias_title, mangaId: r.alias_manga_id ?? null }));
  }

  /** The canonical listing for a key (its name and series id), if it has merges. */
  canonOf(canonKey: string): { title: string; mangaId: number | null } | null {
    const r = this.db.prepare("SELECT canon_title, canon_manga_id FROM title_alias WHERE canon_key = ? AND canon_manga_id IS NOT NULL LIMIT 1").get(canonKey) as
      | { canon_title: string; canon_manga_id: number | null }
      | undefined;
    const any = r ?? (this.db.prepare("SELECT canon_title, canon_manga_id FROM title_alias WHERE canon_key = ? LIMIT 1").get(canonKey) as { canon_title: string; canon_manga_id: number | null } | undefined);
    return any ? { title: any.canon_title, mangaId: any.canon_manga_id ?? null } : null;
  }

  canonTitle(canonKey: string): string | null {
    return this.canonOf(canonKey)?.title ?? null;
  }

  /** How each merged series is shown: canonical key -> its name, the series whose cover it uses, and (if chosen) whose description and tags. */
  titlePrimaries(): Map<string, { title: string; mangaId: number | null; descMangaId: number | null; tagsMangaId: number | null }> {
    const out = new Map<string, { title: string; mangaId: number | null; descMangaId: number | null; tagsMangaId: number | null }>();
    const keys = this.db.prepare("SELECT DISTINCT canon_key FROM title_alias").all() as { canon_key: string }[];
    const get = this.db.prepare("SELECT title, manga_id, desc_manga_id, tags_manga_id FROM title_primary WHERE canon_key = ?");
    for (const { canon_key } of keys) {
      const p = get.get(canon_key) as { title: string; manga_id: number | null; desc_manga_id: number | null; tags_manga_id: number | null } | undefined;
      const c = p ? { title: p.title, mangaId: p.manga_id ?? null } : this.canonOf(canon_key);
      if (c) out.set(canon_key, { ...c, descMangaId: p?.desc_manga_id ?? null, tagsMangaId: p?.tags_manga_id ?? null });
    }
    return out;
  }

  /** Every listing of a merged series: the canonical one, then each merged name. */
  listings(canonKey: string): { key: string; title: string; mangaId: number | null }[] {
    const c = this.canonOf(canonKey);
    return [...(c ? [{ key: canonKey, title: c.title, mangaId: c.mangaId }] : []), ...this.mergedNames(canonKey)];
  }

  /**
   * Chooses, separately, which listing a merged series takes its name, its cover, its description and its
   * tags from (each given as a listing's key; null for the last two goes back to the opened series' own).
   */
  setDisplay(canonKey: string, pick: { title?: string; cover?: string; description?: string | null; tags?: string | null }): void {
    const all = this.listings(canonKey);
    const find = (k: string) => all.find((n) => n.key === k) ?? null;
    const row = this.db.prepare("SELECT title, manga_id, desc_manga_id, tags_manga_id FROM title_primary WHERE canon_key = ?").get(canonKey) as { title: string; manga_id: number | null; desc_manga_id: number | null; tags_manga_id: number | null } | undefined;
    const base = row ?? { ...(this.canonOf(canonKey) ?? { title: "", mangaId: null }), manga_id: this.canonOf(canonKey)?.mangaId ?? null, desc_manga_id: null, tags_manga_id: null };
    let title = base.title;
    let cover = base.manga_id;
    let desc = base.desc_manga_id;
    let tags = base.tags_manga_id;
    if (pick.title !== undefined) {
      const n = find(pick.title);
      if (n) title = n.title;
    }
    if (pick.cover !== undefined) {
      const n = find(pick.cover);
      if (n) cover = n.mangaId;
    }
    if (pick.description !== undefined) desc = pick.description === null ? null : find(pick.description)?.mangaId ?? desc;
    if (pick.tags !== undefined) tags = pick.tags === null ? null : find(pick.tags)?.mangaId ?? tags;
    if (!title) return;
    this.db
      .prepare(
        "INSERT INTO title_primary (canon_key, title, manga_id, desc_manga_id, tags_manga_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT(canon_key) DO UPDATE SET title = excluded.title, manga_id = excluded.manga_id, desc_manga_id = excluded.desc_manga_id, tags_manga_id = excluded.tags_manga_id",
      )
      .run(canonKey, title, cover, desc, tags);
  }

  /** Shows a merged series as one of its listings (name and cover). */
  setPrimary(canonKey: string, key: string): void {
    this.setDisplay(canonKey, { title: key, cover: key });
  }

  /**
   * Makes `aliasKey` the same series as `canonKey`. Both are raw normalized keys (no aliasing applied).
   * Anything already merged into the alias moves to the canonical title too. The series ids are each
   * listing's, for covers. The series stays shown as its current primary (the canonical one at first).
   */
  mergeTitles(aliasKey: string, aliasTitle: string, canonKey: string, canonTitle: string, ids: { alias?: number | null; canon?: number | null } = {}): void {
    if (!aliasKey || !canonKey || aliasKey === canonKey) return;
    this.transaction(() => this.applyMerge(aliasKey, aliasTitle, canonKey, canonTitle, ids));
  }

  private applyMerge(aliasKey: string, aliasTitle: string, canonKey: string, canonTitle: string, ids: { alias?: number | null; canon?: number | null }): void {
    const now = new Date().toISOString();
    const canonId = ids.canon ?? this.canonOf(canonKey)?.mangaId ?? null;
    this.db.prepare("UPDATE title_alias SET canon_key = ?, canon_title = ?, canon_manga_id = ? WHERE canon_key = ?").run(canonKey, canonTitle, canonId, aliasKey);
    this.db.prepare("DELETE FROM title_alias WHERE alias_key = ?").run(canonKey);
    this.db.prepare("DELETE FROM title_primary WHERE canon_key = ?").run(aliasKey);
    this.db
      .prepare(
        `INSERT INTO title_alias (alias_key, alias_title, canon_key, canon_title, at, alias_manga_id, canon_manga_id) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(alias_key) DO UPDATE SET alias_title = excluded.alias_title, canon_key = excluded.canon_key, canon_title = excluded.canon_title, at = excluded.at,
           alias_manga_id = COALESCE(excluded.alias_manga_id, alias_manga_id), canon_manga_id = excluded.canon_manga_id`,
      )
      .run(aliasKey, aliasTitle, canonKey, canonTitle, now, ids.alias ?? null, canonId);
    this.db.prepare("UPDATE title_alias SET canon_manga_id = ? WHERE canon_key = ? AND canon_manga_id IS NULL").run(canonId, canonKey);
  }

  unmergeTitle(aliasKey: string): void {
    const row = this.db.prepare("SELECT canon_key, alias_title, alias_manga_id FROM title_alias WHERE alias_key = ?").get(aliasKey) as
      | { canon_key: string; alias_title: string; alias_manga_id: number | null }
      | undefined;
    this.db.prepare("DELETE FROM title_alias WHERE alias_key = ?").run(aliasKey);
    if (!row) return;
    const left = this.db.prepare("SELECT 1 FROM title_alias WHERE canon_key = ? LIMIT 1").get(row.canon_key);
    const primary = this.db.prepare("SELECT title, manga_id, desc_manga_id, tags_manga_id FROM title_primary WHERE canon_key = ?").get(row.canon_key) as
      | { title: string; manga_id: number | null; desc_manga_id: number | null; tags_manga_id: number | null }
      | undefined;
    // No merges left, or the display used the listing that's gone: back to the canonical listing.
    const usedIt = primary && (primary.title === row.alias_title || (row.alias_manga_id !== null && (primary.manga_id === row.alias_manga_id || primary.desc_manga_id === row.alias_manga_id || primary.tags_manga_id === row.alias_manga_id)));
    if (!left || usedIt) this.db.prepare("DELETE FROM title_primary WHERE canon_key = ?").run(row.canon_key);
  }

  seriesAdult(ids: number[]): Map<number, boolean> {
    const get = this.db.prepare("SELECT adult FROM series_adult WHERE manga_id = ?");
    const out = new Map<number, boolean>();
    for (const id of ids) {
      const r = get.get(id) as { adult: number } | undefined;
      if (r) out.set(id, r.adult === 1);
    }
    return out;
  }

  /**
   * Whether a series is already known to be 18+ (a mark you made or the check's answer, else any place that
   * remembers it as 18+). Used to keep its pages out of reach while 18+ mode is off; a series never seen
   * before is judged when its page is loaded.
   */
  knownAdult(mangaId: number): boolean {
    const checked = this.db.prepare("SELECT adult FROM series_adult WHERE manga_id = ?").get(mangaId) as { adult: number } | undefined;
    if (checked) return checked.adult === 1;
    for (const table of ["library", "series_meta", "likes", "not_interested"]) {
      try {
        if (this.db.prepare(`SELECT 1 FROM ${table} WHERE manga_id = ? AND adult = 1`).get(mangaId)) return true;
      } catch {
        // A table without that column on an old database.
      }
    }
    return false;
  }

  putSeriesAdult(mangaId: number, adult: boolean, basis: string): void {
    this.db
      .prepare("INSERT INTO series_adult (manga_id, adult, basis, checked_at) VALUES (?, ?, ?, ?) ON CONFLICT(manga_id) DO UPDATE SET adult = excluded.adult, basis = excluded.basis, checked_at = excluded.checked_at")
      .run(mangaId, adult ? 1 : 0, basis, new Date().toISOString());
  }

  /**
   * Moves a library series to the same series on another source: the library entry, categories,
   * read chapters (matched by chapter number) and your place all follow.
   */
  switchSource(
    fromId: number,
    to: { mangaId: number; sourceId: string; sourceName: string | null; title: string },
    chapters: { from: { id: number; chapterNumber: number }[]; to: { id: number; chapterNumber: number; name: string }[] },
  ): void {
    this.transaction(() => this.applySwitch(fromId, to, chapters));
  }

  private applySwitch(
    fromId: number,
    to: { mangaId: number; sourceId: string; sourceName: string | null; title: string },
    chapters: { from: { id: number; chapterNumber: number }[]; to: { id: number; chapterNumber: number; name: string }[] },
  ): void {
    const row = this.db.prepare("SELECT * FROM library WHERE manga_id = ?").get(fromId) as Record<string, unknown> | undefined;
    if (!row) return;
    const byNumber = new Map(chapters.to.filter((c) => c.chapterNumber >= 0).map((c) => [c.chapterNumber, c]));
    const readHere = new Set(this.readChapterIds(fromId));
    const readNumbers = new Set(chapters.from.filter((c) => readHere.has(c.id)).map((c) => c.chapterNumber));
    this.addToLibrary({ mangaId: to.mangaId, sourceId: to.sourceId, sourceName: to.sourceName, title: to.title, adult: row.adult === 1 });
    this.db.prepare("UPDATE library SET added_at = ?, genres = ? WHERE manga_id = ?").run(row.added_at as string, row.genres as string, to.mangaId);
    this.setChapterNumbers(to.mangaId, chapters.to.map((c) => c.chapterNumber));
    this.setSeriesCategories(to.mangaId, [...new Set([...this.seriesCategories(to.mangaId), ...this.seriesCategories(fromId)])]);
    this.setChaptersRead(to.mangaId, [...readNumbers].map((n) => byNumber.get(n)?.id).filter((x): x is number => x !== undefined), true);
    const p = this.getProgress(fromId);
    const match = p ? byNumber.get(p.chapterNumber) : undefined;
    // A place further on in the other listing stays.
    const there = this.getProgress(to.mangaId);
    if (p && match && (!there || there.chapterNumber <= p.chapterNumber)) {
      this.saveProgress(to.mangaId, { chapterId: match.id, chapterNumber: match.chapterNumber, chapterName: match.name, pageIndex: p.pageIndex, pageOffset: p.pageOffset, finished: readNumbers.has(match.chapterNumber) });
    }
    this.db.prepare("DELETE FROM library_categories WHERE manga_id = ?").run(fromId);
    this.removeFromLibrary(fromId);
  }

  /** Remembers that another source is further ahead for a library series, unless that was already turned down. */
  offerSwitch(o: SwitchOffer): boolean {
    const old = this.db.prepare("SELECT dismissed_latest FROM switch_offers WHERE manga_id = ?").get(o.mangaId) as { dismissed_latest: number | null } | undefined;
    // Turned down before: only ask again once it's even further ahead than when you said no.
    if (old?.dismissed_latest != null && o.toLatest <= old.dismissed_latest) return false;
    this.db
      .prepare(
        `INSERT INTO switch_offers (manga_id, to_manga_id, to_source_id, to_source_name, to_latest, from_latest, created_at, dismissed_latest, kind, to_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
         ON CONFLICT(manga_id) DO UPDATE SET to_manga_id = excluded.to_manga_id, to_source_id = excluded.to_source_id,
           to_source_name = excluded.to_source_name, to_latest = excluded.to_latest, from_latest = excluded.from_latest,
           created_at = excluded.created_at, dismissed_latest = NULL, kind = excluded.kind, to_version = excluded.to_version`,
      )
      .run(o.mangaId, o.toMangaId, o.toSourceId, o.toSourceName, o.toLatest, o.fromLatest, new Date().toISOString(), o.kind ?? "ahead", o.toVersion ?? null);
    return true;
  }

  switchOffers(includeAdult = false): (SwitchOffer & { title: string; fromSourceName: string | null; adult: boolean })[] {
    const rows = this.db
      .prepare(
        `SELECT o.*, l.title, l.source_name, l.adult, l.chapter_numbers FROM switch_offers o JOIN library l ON l.manga_id = o.manga_id
         WHERE o.dismissed_latest IS NULL ${includeAdult ? "" : "AND l.adult = 0"} ORDER BY o.created_at DESC`,
      )
      .all() as Record<string, unknown>[];
    // An offer to move somewhere further ahead is out of date once your own source has caught up (Dan, Dec 5:
    // "Asura stops at 149" when it had 150): drop it, and say where your source is now, not when it was made.
    const live: Record<string, unknown>[] = [];
    for (const r of rows) {
      const own = (JSON.parse((r.chapter_numbers as string) ?? "[]") as number[]).filter((n) => n >= 0);
      const ownLatest = own.length ? Math.max(...own) : null;
      if (ownLatest !== null && (r.kind ?? "ahead") !== "back" && ownLatest >= (r.to_latest as number)) {
        this.clearSwitchOffer(r.manga_id as number);
        continue;
      }
      live.push(ownLatest !== null ? { ...r, from_latest: ownLatest } : r);
    }
    return live.map((r) => ({
      mangaId: r.manga_id as number,
      toMangaId: r.to_manga_id as number,
      toSourceId: r.to_source_id as string,
      toSourceName: (r.to_source_name as string | null) ?? null,
      toLatest: r.to_latest as number,
      fromLatest: r.from_latest as number,
      kind: ((r.kind as string | null) ?? "ahead") as SwitchOffer["kind"],
      toVersion: (r.to_version as string | null) ?? null,
      title: r.title as string,
      fromSourceName: (r.source_name as string | null) ?? null,
      adult: r.adult === 1,
    }));
  }

  getSwitchOffer(mangaId: number): SwitchOffer | null {
    const r = this.db.prepare("SELECT * FROM switch_offers WHERE manga_id = ? AND dismissed_latest IS NULL").get(mangaId) as Record<string, unknown> | undefined;
    return r
      ? { mangaId, toMangaId: r.to_manga_id as number, toSourceId: r.to_source_id as string, toSourceName: (r.to_source_name as string | null) ?? null, toLatest: r.to_latest as number, fromLatest: r.from_latest as number }
      : null;
  }

  dismissSwitchOffer(mangaId: number): void {
    this.db.prepare("UPDATE switch_offers SET dismissed_latest = to_latest WHERE manga_id = ?").run(mangaId);
  }

  clearSwitchOffer(mangaId: number): void {
    this.db.prepare("DELETE FROM switch_offers WHERE manga_id = ?").run(mangaId);
  }

  recordSeriesTags(mangaId: number, tags: string[]): void {
    this.db
      .prepare("INSERT INTO series_tags (manga_id, tags, seen_at) VALUES (?, ?, ?) ON CONFLICT(manga_id) DO UPDATE SET tags = excluded.tags, seen_at = excluded.seen_at")
      .run(mangaId, JSON.stringify(tags), new Date().toISOString());
    this.tagStatsCache = null;
  }

  seriesTags(mangaId: number): string[] | null {
    const row = this.db.prepare("SELECT tags FROM series_tags WHERE manga_id = ?").get(mangaId) as { tags: string } | undefined;
    return row ? (JSON.parse(row.tags) as string[]) : null;
  }

  /** A series' tags as shown: a merged series can take them from one of its listings; otherwise its own. */
  private shownTags(title: string, own: string[]): string[] {
    const from = chosenTagsFrom(title);
    const chosen = from === null ? null : this.seriesTags(from);
    return chosen?.length ? chosen : own;
  }

  private tagStatsCache: { total: number; counts: Map<string, number> } | null = null;

  /** How many known series carry each tag (keys are whatever `key` maps a tag to). */
  tagStats(key: (tag: string) => string): { total: number; counts: Map<string, number> } {
    if (this.tagStatsCache) return this.tagStatsCache;
    const counts = new Map<string, number>();
    const rows = this.db.prepare("SELECT tags FROM series_tags").all() as { tags: string }[];
    for (const r of rows) {
      for (const k of new Set((JSON.parse(r.tags) as string[]).map(key))) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    this.tagStatsCache = { total: rows.length, counts };
    return this.tagStatsCache;
  }

  close(): void {
    this.db.close();
  }

  /** How much is in here, to compare with a backup. */
  summary(): { series: number; chaptersRead: number; lastRead: string | null } {
    const one = <T>(sql: string) => this.db.prepare(sql).get() as T;
    return {
      series: one<{ n: number }>("SELECT COUNT(*) AS n FROM library").n,
      chaptersRead: one<{ n: number }>("SELECT COUNT(*) AS n FROM chapters_read").n,
      lastRead: one<{ at: string | null }>("SELECT MAX(updated_at) AS at FROM progress").at,
    };
  }

  /**
   * For a backup about to replace `current`: takes over what describes this NAS today rather than your library.
   * That's the list of downloaded chapters (it has to match the files on disk) and, if a PIN is set, the PIN and
   * passkeys, so an old backup can't bring back a forgotten PIN or drop the lock. Everyone starts out locked.
   */
  keepFrom(current: Store): void {
    const copy = (table: string) => {
      this.db.exec(`DELETE FROM ${table}`);
      for (const row of current.db.prepare(`SELECT * FROM ${table}`).all() as Record<string, SQLInputValue>[]) {
        const columns = Object.keys(row);
        this.db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...columns.map((c) => row[c]));
      }
    };
    this.db.exec("BEGIN");
    try {
      copy("downloads");
      const pin = current.getSetting("adult_pin");
      if (pin !== null) {
        this.setSetting("adult_pin", pin);
        copy("adult_passkeys");
      }
      this.db.exec("DELETE FROM settings WHERE key = 'adult_sessions'");
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Writes a consistent copy of the whole database to `path` (safe while the app is running). */
  backupTo(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    this.db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
  }

  /**
   * Adds chapters to the download queue; ones already queued or finished are left alone. Asking for a failed
   * chapter (or one waiting to be tried again) starts it over.
   */
  queueDownloads(
    series: { mangaId: number; title: string; sourceName: string | null; adult: boolean },
    chapters: { id: number; name: string; number: number }[],
  ): number {
    const insert = this.db.prepare(
      `INSERT INTO downloads (chapter_id, manga_id, manga_title, source_name, adult, chapter_name, chapter_number, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?)
       ON CONFLICT(chapter_id) DO UPDATE SET status = 'queued', error = NULL, attempts = 0, retry_at = NULL
       WHERE downloads.status = 'failed' OR (downloads.status = 'queued' AND downloads.retry_at IS NOT NULL)`,
    );
    const now = new Date().toISOString();
    return this.transaction(() => {
      let added = 0;
      for (const c of chapters) {
        const before = this.getDownload(c.id);
        insert.run(c.id, series.mangaId, series.title, series.sourceName, series.adult ? 1 : 0, c.name, c.number, now);
        if (!before || before.status === "failed" || before.retryAt) added++;
      }
      return added;
    });
  }

  getDownload(chapterId: number): DownloadRow | null {
    const r = this.db.prepare("SELECT * FROM downloads WHERE chapter_id = ?").get(chapterId) as Record<string, unknown> | undefined;
    return r ? toDownload(r) : null;
  }

  /** The oldest chapter waiting to download that isn't resting after a failure. */
  nextQueuedDownload(now = new Date()): DownloadRow | null {
    const r = this.db
      .prepare("SELECT * FROM downloads WHERE status = 'queued' AND (retry_at IS NULL OR retry_at <= ?) ORDER BY created_at, chapter_id LIMIT 1")
      .get(now.toISOString()) as Record<string, unknown> | undefined;
    return r ? toDownload(r) : null;
  }

  /** When the first resting chapter may be tried again; null when none is resting. */
  nextRetryAt(): string | null {
    const r = this.db.prepare("SELECT MIN(retry_at) AS at FROM downloads WHERE status = 'queued' AND retry_at IS NOT NULL").get() as { at: string | null };
    return r.at;
  }

  /** Starts a failed or resting chapter over; false if it's neither. */
  retryDownload(chapterId: number): boolean {
    return (
      this.db
        .prepare("UPDATE downloads SET status = 'queued', error = NULL, attempts = 0, retry_at = NULL WHERE chapter_id = ? AND (status = 'failed' OR (status = 'queued' AND retry_at IS NOT NULL))")
        .run(chapterId).changes > 0
    );
  }

  /** Puts a chapter back in the queue, not to be tried before `retryAt`. */
  restDownload(chapterId: number, retryAt: Date, failure?: { error: string; attempts: number }): void {
    this.db
      .prepare("UPDATE downloads SET status = 'queued', retry_at = ?, error = COALESCE(?, error), attempts = COALESCE(?, attempts) WHERE chapter_id = ?")
      .run(retryAt.toISOString(), failure?.error ?? null, failure?.attempts ?? null, chapterId);
  }

  /** Chapters waiting to download, in the order they'll go. */
  queuedDownloads(): DownloadRow[] {
    return (this.db.prepare("SELECT * FROM downloads WHERE status = 'queued' ORDER BY created_at, chapter_id").all() as Record<string, unknown>[]).map(toDownload);
  }

  /** Drops every chapter still waiting (not the one downloading); returns how many. */
  clearQueuedDownloads(mangaId?: number): number {
    if (mangaId !== undefined) return Number(this.db.prepare("DELETE FROM downloads WHERE status = 'queued' AND manga_id = ?").run(mangaId).changes);
    return Number(this.db.prepare("DELETE FROM downloads WHERE status = 'queued'").run().changes);
  }

  setDownloadState(chapterId: number, state: { status: DownloadRow["status"]; pages?: number; bytes?: number; error?: string | null }): void {
    this.db
      .prepare("UPDATE downloads SET status = ?, pages = COALESCE(?, pages), bytes = COALESCE(?, bytes), error = ?, retry_at = NULL WHERE chapter_id = ?")
      .run(state.status, state.pages ?? null, state.bytes ?? null, state.error ?? null, chapterId);
  }

  /** After a restart, anything that was mid-download goes back in the queue. */
  requeueInterruptedDownloads(): void {
    this.db.prepare("UPDATE downloads SET status = 'queued' WHERE status = 'downloading'").run();
  }

  downloads(includeAdult = false, mangaId?: number): DownloadRow[] {
    const where = [includeAdult ? "1" : "adult = 0", mangaId === undefined ? "1" : "manga_id = ?"].join(" AND ");
    const stmt = this.db.prepare(`SELECT * FROM downloads WHERE ${where} ORDER BY manga_title, chapter_number, chapter_id`);
    return (mangaId === undefined ? stmt.all() : stmt.all(mangaId)).map((r) => toDownload(r as Record<string, unknown>));
  }

  deleteDownload(chapterId: number): void {
    this.db.prepare("DELETE FROM downloads WHERE chapter_id = ?").run(chapterId);
  }

  /** Notes that a library series got new chapters, for the Updates page and the home page. */
  addUpdate(u: { mangaId: number; title: string; sourceName: string | null; adult: boolean; latestNumber: number; newCount: number; caughtUp: boolean; elsewhere?: boolean }): void {
    this.db
      .prepare(
        `INSERT INTO updates (manga_id, title, source_name, adult, latest_number, new_count, caught_up, detected_at, elsewhere)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(u.mangaId, u.title, u.sourceName, u.adult ? 1 : 0, u.latestNumber, u.newCount, u.caughtUp ? 1 : 0, new Date().toISOString(), u.elsewhere ? 1 : 0);
  }

  updates(opts: { includeAdult?: boolean; caughtUpOnly?: boolean; limit?: number } = {}, library: LibraryItem[] = this.library(true)): UpdateRow[] {
    const { includeAdult = false, caughtUpOnly = false, limit = 100 } = opts;
    const where = [includeAdult ? "1" : "adult = 0", caughtUpOnly ? "caught_up = 1" : "1"].join(" AND ");
    // Whether each update has since been dealt with: read on any source of the series (read numbers are kept
    // per series, not per listing), or now on the library's own source (an "elsewhere" update that caught up).
    const readStmt = this.db.prepare("SELECT 1 FROM read_numbers WHERE title_key = ? AND chapter_number >= ? LIMIT 1");
    const mine = new Map<string, number>();
    for (const l of library) {
      const k = normalizeTitle(l.title);
      if (l.latestNumber !== null) mine.set(k, Math.max(mine.get(k) ?? -1, l.latestNumber));
    }
    return (this.db.prepare(`SELECT * FROM updates WHERE ${where} ORDER BY detected_at DESC, id DESC LIMIT ?`).all(limit) as Record<string, unknown>[]).map((r) => {
      const key = normalizeTitle(r.title as string);
      const latest = r.latest_number as number;
      return {
        mangaId: r.manga_id as number,
        title: r.title as string,
        sourceName: (r.source_name as string | null) ?? null,
        adult: r.adult === 1,
        latestNumber: latest,
        newCount: r.new_count as number,
        caughtUp: r.caught_up === 1,
        detectedAt: r.detected_at as string,
        elsewhere: r.elsewhere === 1,
        read: key ? readStmt.get(key, latest) !== undefined : false,
        onYourSource: (mine.get(key) ?? -1) >= latest,
      };
    });
  }

  /** The furthest chapter number you've finished of a series (any source), or null. */
  furthestRead(titleKey: string): number | null {
    const r = this.db.prepare("SELECT MAX(chapter_number) AS n FROM read_numbers WHERE title_key = ?").get(titleKey) as { n: number | null } | undefined;
    return r?.n ?? null;
  }

  /**
   * The Updates page: one row per library series with chapters you haven't read (Dan, Dec 5). It shows your
   * library's own source when that has the newest chapter, and another source only when yours is behind and
   * no "Move to …?" offer already covers it. Rows you've read up to are gone; `unread` says how many you're behind.
   */
  updateFeed(opts: { includeAdult?: boolean; caughtUpOnly?: boolean; limit?: number } = {}): (UpdateRow & { unread: number })[] {
    const { includeAdult = false, caughtUpOnly = false, limit = 100 } = opts;
    const library = this.library(true);
    const rows = this.updates({ includeAdult, limit: 500 }, library);
    const lib = new Map<string, LibraryItem>();
    for (const l of library) {
      if (l.adult && !includeAdult) continue;
      const k = normalizeTitle(l.title);
      if (k && !lib.has(k)) lib.set(k, l);
    }
    const offered = new Set(this.switchOffers(includeAdult).map((o) => o.mangaId));
    const groups = new Map<string, UpdateRow[]>();
    for (const r of rows) {
      const k = normalizeTitle(r.title);
      if (!k) continue;
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    const out: (UpdateRow & { unread: number })[] = [];
    for (const [k, list] of groups) {
      const mine = lib.get(k);
      if (!mine) continue;
      const latest = Math.max(...list.map((r) => r.latestNumber));
      const read = this.furthestRead(k) ?? -Infinity;
      if (read >= latest) continue;
      const newest = list.reduce((a, b) => (b.detectedAt > a.detectedAt ? b : a));
      const caughtUp = list.some((r) => r.caughtUp);
      if (caughtUpOnly && !caughtUp) continue;
      if (mine.latestNumber !== null && mine.latestNumber >= latest) {
        out.push({
          ...newest,
          mangaId: mine.mangaId,
          title: mine.title,
          sourceName: mine.sourceName,
          latestNumber: latest,
          elsewhere: false,
          caughtUp,
          unread: Math.max(1, mine.unread ?? 1),
        });
        continue;
      }
      // Your source is behind: the "Move to …?" card says it, so no second row.
      if (offered.has(mine.mangaId)) continue;
      const ahead = list.filter((r) => r.latestNumber === latest).reduce((a, b) => (b.detectedAt > a.detectedAt ? b : a));
      const ownLatest = mine.latestNumber ?? -Infinity;
      out.push({ ...ahead, latestNumber: latest, elsewhere: true, caughtUp, unread: Math.max(1, (mine.unread ?? 0) + (ahead.newCount || 1)), onYourSource: ownLatest >= latest });
    }
    return out.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt)).slice(0, limit);
  }

  /** When the library was last checked for new chapters. */
  lastChecked(): string | null {
    const r = this.db.prepare("SELECT MAX(checked_at) AS t FROM library").get() as { t: string | null };
    return r.t;
  }

  deleteSetting(key: string): void {
    this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
  }

  /** Every setting whose key starts with this prefix, taken literally (a LIKE would treat _ as "any letter"). */
  settingsLike(prefix: string): { key: string; value: string }[] {
    return this.db.prepare("SELECT key, value FROM settings WHERE substr(key, 1, ?) = ?").all(prefix.length, prefix) as { key: string; value: string }[];
  }

  /** Removes every setting whose key starts with this prefix. */
  deleteSettingsLike(prefix: string): void {
    this.db.prepare("DELETE FROM settings WHERE substr(key, 1, ?) = ?").run(prefix.length, prefix);
  }

  getTrackerLink(mangaId: number, service: string): TrackerLink | null {
    const r = this.db.prepare("SELECT * FROM tracker_links WHERE manga_id = ? AND service = ?").get(mangaId, service) as
      | Record<string, unknown>
      | undefined;
    return r ? { mediaId: r.media_id as number, title: r.media_title as string, syncedProgress: r.synced_progress as number } : null;
  }

  setTrackerLink(mangaId: number, service: string, mediaId: number, title: string): void {
    this.db
      .prepare(
        `INSERT INTO tracker_links (manga_id, service, media_id, media_title) VALUES (?, ?, ?, ?)
         ON CONFLICT(manga_id, service) DO UPDATE SET media_id = excluded.media_id, media_title = excluded.media_title, synced_progress = 0`,
      )
      .run(mangaId, service, mediaId, title);
  }

  markTrackerSynced(mangaId: number, service: string, progress: number): void {
    this.db.prepare("UPDATE tracker_links SET synced_progress = ? WHERE manga_id = ? AND service = ?").run(progress, mangaId, service);
  }

  removeTrackerLink(mangaId: number, service: string): void {
    this.db.prepare("DELETE FROM tracker_links WHERE manga_id = ? AND service = ?").run(mangaId, service);
  }

  getSetting(key: string): string | null {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  addToLibrary(entry: { mangaId: number; sourceId: string; sourceName: string | null; title: string; adult?: boolean }): void {
    this.db
      .prepare(
        `INSERT INTO library (manga_id, source_id, source_name, title, added_at, adult)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(manga_id) DO UPDATE SET title = excluded.title, source_name = excluded.source_name, adult = excluded.adult`,
      )
      .run(entry.mangaId, entry.sourceId, entry.sourceName, entry.title, new Date().toISOString(), entry.adult ? 1 : 0);
  }

  /** Removes a series from the library but keeps its reading history. */
  removeFromLibrary(mangaId: number): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM library WHERE manga_id = ?").run(mangaId);
      this.db.prepare("DELETE FROM library_categories WHERE manga_id = ?").run(mangaId);
    });
  }

  librarySnapshot(mangaIds: number[]): LibrarySnapshot[] {
    const get = this.db.prepare("SELECT * FROM library WHERE manga_id = ?");
    return mangaIds.flatMap((id) => {
      const row = get.get(id) as LibrarySnapshot["row"] | undefined;
      return row ? [{ row: { ...row }, shelves: this.seriesCategories(id) }] : [];
    });
  }

  /** Puts removed entries back as they were; ones added again since are left alone. */
  restoreLibrary(entries: LibrarySnapshot[]): void {
    for (const { row, shelves } of entries) {
      const columns = Object.keys(row);
      const added = this.db
        .prepare(`INSERT OR IGNORE INTO library (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
        .run(...Object.values(row)).changes;
      if (added) this.setSeriesCategories(row.manga_id as number, shelves);
    }
  }

  /** Remembers a series' genres so "For you" can learn what you like. */
  setGenres(mangaId: number, genres: string[]): void {
    this.db.prepare("UPDATE library SET genres = ? WHERE manga_id = ?").run(JSON.stringify(genres), mangaId);
  }

  genresKnown(mangaId: number): boolean {
    const r = this.db.prepare("SELECT genres FROM library WHERE manga_id = ?").get(mangaId) as { genres: string } | undefined;
    return !!r && r.genres !== "[]";
  }

  /** Genres across the library, weighted: series you've read count double. Most liked first. */
  tasteProfile(adult = false): { genre: string; weight: number }[] {
    const rows = this.db
      .prepare(
        `SELECT l.genres AS genres, EXISTS (SELECT 1 FROM progress p WHERE p.manga_id = l.manga_id) AS started
         FROM library l WHERE l.adult = ?`,
      )
      .all(adult ? 1 : 0) as { genres: string; started: number }[];
    const weights = new Map<string, { genre: string; weight: number }>();
    for (const r of rows) {
      for (const g of JSON.parse(r.genres) as string[]) {
        const key = g.toLowerCase();
        const entry = weights.get(key) ?? { genre: g, weight: 0 };
        entry.weight += r.started ? 2 : 1;
        weights.set(key, entry);
      }
    }
    return [...weights.values()].sort((a, b) => b.weight - a.weight || a.genre.localeCompare(b.genre));
  }

  /**
   * The series "For you" learns from, with how much each says about your taste: library series
   * (read ones more, recently read most), plus series you've read a few chapters of without adding.
   */
  likedSeries(adult = false): { mangaId: number; title: string; tags: string[]; weight: number }[] {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const rows = this.db
      .prepare(
        `SELECT l.manga_id AS id, l.title AS title, l.genres AS genres, p.updated_at AS lastRead,
                (SELECT COUNT(*) FROM chapters_read c WHERE c.manga_id = l.manga_id) AS readCount
         FROM library l LEFT JOIN progress p ON p.manga_id = l.manga_id WHERE l.adult = ?`,
      )
      .all(adult ? 1 : 0) as { id: number; title: string; genres: string; lastRead: string | null; readCount: number }[];
    const out: { mangaId: number; title: string; tags: string[]; weight: number }[] = [];
    const seen = new Set<number>();
    const recency = (at: string | null) => {
      if (!at) return 1;
      const age = (now - Date.parse(at)) / day;
      return age < 14 ? 1.5 : age > 120 ? 0.7 : 1;
    };
    for (const r of rows) {
      let tags = JSON.parse(r.genres) as string[];
      if (tags.length === 0) tags = this.seriesTags(r.id) ?? [];
      tags = this.shownTags(r.title, tags);
      if (tags.length === 0) continue;
      const started = r.lastRead !== null || r.readCount > 0;
      const base = started ? 2 + Math.min(2, Math.log2(1 + r.readCount) / 3) : 1;
      out.push({ mangaId: r.id, title: r.title, tags, weight: base * recency(r.lastRead) });
      seen.add(r.id);
    }
    // A ♥ is the clearest signal there is: it counts most, in the library or not.
    const likes = this.db.prepare("SELECT manga_id AS id, title FROM likes WHERE adult = ?").all(adult ? 1 : 0) as { id: number; title: string }[];
    for (const r of likes) {
      // A ♥ on another listing of a series in your library (another source, a merged name) is still that series.
      const have = out.find((o) => o.mangaId === r.id || normalizeTitle(o.title) === normalizeTitle(r.title));
      if (have) {
        have.weight += 3;
        continue;
      }
      const tags = this.shownTags(r.title, this.seriesTags(r.id) ?? []);
      if (tags.length === 0) continue;
      out.push({ mangaId: r.id, title: r.title, tags, weight: 4 });
      seen.add(r.id);
    }
    // Read a few chapters of something without adding it: still a sign you liked it.
    const extra = this.db
      .prepare(
        `SELECT m.manga_id AS id, m.title AS title, COUNT(c.chapter_id) AS readCount, MAX(c.read_at) AS lastRead
         FROM series_meta m JOIN chapters_read c ON c.manga_id = m.manga_id
         WHERE m.adult = ? GROUP BY m.manga_id HAVING COUNT(c.chapter_id) >= 3`,
      )
      .all(adult ? 1 : 0) as { id: number; title: string; readCount: number; lastRead: string | null }[];
    for (const r of extra) {
      if (seen.has(r.id)) continue;
      const tags = this.shownTags(r.title, this.seriesTags(r.id) ?? []);
      if (tags.length === 0) continue;
      out.push({ mangaId: r.id, title: r.title, tags, weight: 1.5 * recency(r.lastRead) });
    }
    // One series counts once, however many listings of it you have (sources, merged names): at its strongest
    // weight, with every tag any of its listings carries (Dan, Nov 25: a theme said "like X and X").
    const bySeries = new Map<string, (typeof out)[number]>();
    for (const o of out) {
      const k = normalizeTitle(o.title) || `#${o.mangaId}`;
      const have = bySeries.get(k);
      if (!have) {
        bySeries.set(k, { ...o, tags: [...o.tags] });
        continue;
      }
      const lower = new Set(have.tags.map((t) => t.toLowerCase()));
      const tags = [...have.tags, ...o.tags.filter((t) => !lower.has(t.toLowerCase()))];
      bySeries.set(k, o.weight > have.weight ? { ...o, tags } : { ...have, tags });
    }
    return [...bySeries.values()];
  }

  setLiked(mangaId: number, title: string, adult: boolean, on: boolean): void {
    if (!on) {
      this.db.prepare("DELETE FROM likes WHERE manga_id = ?").run(mangaId);
      return;
    }
    this.db
      .prepare("INSERT INTO likes (manga_id, title, adult, at) VALUES (?, ?, ?, ?) ON CONFLICT(manga_id) DO UPDATE SET title = excluded.title, adult = excluded.adult")
      .run(mangaId, title, adult ? 1 : 0, new Date().toISOString());
  }

  /** Series you ♥'d, newest like first; 18+ ones only when asked for (18+ mode on). */
  likes(includeAdult = false): { mangaId: number; title: string; sourceName: string | null; adult: boolean; inLibrary: boolean; likedAt: string; progress: Progress | null }[] {
    const rows = this.db
      .prepare(
        `SELECT k.manga_id AS id, COALESCE(l.title, k.title) AS title, COALESCE(l.source_name, m.source_name) AS source_name,
                k.adult AS adult, l.manga_id IS NOT NULL AS in_library, k.at AS at, p.*
         FROM likes k
         LEFT JOIN library l ON l.manga_id = k.manga_id
         LEFT JOIN series_meta m ON m.manga_id = k.manga_id
         LEFT JOIN progress p ON p.manga_id = k.manga_id
         ${includeAdult ? "" : "WHERE k.adult = 0"}
         ORDER BY k.at DESC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      mangaId: r.id as number,
      title: r.title as string,
      sourceName: (r.source_name as string | null) ?? null,
      adult: r.adult === 1,
      inLibrary: r.in_library === 1,
      likedAt: r.at as string,
      progress: r.chapter_id == null ? null : toProgress(r),
    }));
  }

  isLiked(mangaId: number): boolean {
    return this.db.prepare("SELECT 1 FROM likes WHERE manga_id = ?").get(mangaId) !== undefined;
  }

  markNotInterested(mangaId: number, title: string, adult: boolean, on: boolean): void {
    if (!on) {
      this.db.prepare("DELETE FROM not_interested WHERE manga_id = ?").run(mangaId);
      return;
    }
    this.db
      .prepare("INSERT INTO not_interested (manga_id, title, title_key, adult, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(manga_id) DO UPDATE SET at = excluded.at")
      .run(mangaId, title, normalizeTitle(title), adult ? 1 : 0, new Date().toISOString());
  }

  /** Series you said you're not interested in, with their tags (when known). */
  notInterested(adult = false): { mangaId: number; title: string; titleKey: string; tags: string[] }[] {
    const rows = this.db.prepare("SELECT manga_id AS mangaId, title, title_key AS titleKey FROM not_interested WHERE adult = ? ORDER BY at DESC").all(adult ? 1 : 0) as {
      mangaId: number;
      title: string;
      titleKey: string;
    }[];
    return rows.map((r) => ({ ...r, tags: this.seriesTags(r.mangaId) ?? [] }));
  }

  /** Normalized titles you already have, so recommendations skip them. */
  libraryTitles(adult?: boolean): string[] {
    const rows = (adult === undefined
      ? this.db.prepare("SELECT title FROM library").all()
      : this.db.prepare("SELECT title FROM library WHERE adult = ?").all(adult ? 1 : 0)) as { title: string }[];
    return rows.map((r) => r.title);
  }

  inLibrary(mangaId: number): boolean {
    return this.db.prepare("SELECT 1 FROM library WHERE manga_id = ?").get(mangaId) !== undefined;
  }

  /** Remembers which chapters the source has, so the library can show how many are unread. */
  setChapterNumbers(mangaId: number, numbers: number[]): void {
    this.db
      .prepare("UPDATE library SET chapter_numbers = ?, checked_at = ? WHERE manga_id = ?")
      .run(JSON.stringify(numbers), new Date().toISOString(), mangaId);
  }

  /** Notes how a source answered, so the Sources page can show which ones are reliable. */
  recordSource(sourceId: string, name: string, r: { ok: boolean; ms: number; error?: string }): void {
    const now = new Date().toISOString();
    const row = this.db.prepare("SELECT avg_ms FROM source_health WHERE source_id = ?").get(sourceId) as
      | { avg_ms: number | null }
      | undefined;
    if (!row) this.db.prepare("INSERT INTO source_health (source_id, name) VALUES (?, ?)").run(sourceId, name);
    if (r.ok) {
      // Moving average, so one slow day doesn't stick forever.
      const avg = row?.avg_ms == null ? r.ms : row.avg_ms * 0.7 + r.ms * 0.3;
      this.db
        .prepare("UPDATE source_health SET name = ?, ok_count = ok_count + 1, avg_ms = ?, last_ok = ? WHERE source_id = ?")
        .run(name, avg, now, sourceId);
    } else {
      this.db
        .prepare("UPDATE source_health SET name = ?, fail_count = fail_count + 1, last_fail = ?, last_error = ? WHERE source_id = ?")
        .run(name, now, r.error ?? "unknown error", sourceId);
    }
  }

  sourceHealth(): SourceHealth[] {
    return (this.db.prepare("SELECT * FROM source_health").all() as Record<string, unknown>[]).map((r) => ({
      sourceId: r.source_id as string,
      name: r.name as string,
      okCount: r.ok_count as number,
      failCount: r.fail_count as number,
      avgMs: (r.avg_ms as number | null) ?? null,
      lastOk: (r.last_ok as string | null) ?? null,
      lastFail: (r.last_fail as string | null) ?? null,
      lastError: (r.last_error as string | null) ?? null,
    }));
  }

  saveProgress(mangaId: number, input: ProgressInput): void {
    const now = new Date().toISOString();
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO progress (manga_id, chapter_id, chapter_number, chapter_name, page_index, page_offset, updated_at, page_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(manga_id) DO UPDATE SET
             page_count = COALESCE(excluded.page_count, CASE WHEN chapter_id = excluded.chapter_id THEN page_count END),
             chapter_id = excluded.chapter_id, chapter_number = excluded.chapter_number,
             chapter_name = excluded.chapter_name, page_index = excluded.page_index,
             page_offset = excluded.page_offset, updated_at = excluded.updated_at`,
        )
        .run(mangaId, input.chapterId, input.chapterNumber, input.chapterName, input.pageIndex, input.pageOffset, now, input.pageCount ?? null);
      if (input.finished) {
        this.db
          .prepare("INSERT OR IGNORE INTO chapters_read (manga_id, chapter_id, read_at) VALUES (?, ?, ?)")
          .run(mangaId, input.chapterId, now);
        this.recordReadNumbers(mangaId, [input.chapterNumber], true);
      }
    });
  }

  getProgress(mangaId: number): Progress | null {
    const row = this.db.prepare("SELECT * FROM progress WHERE manga_id = ?").get(mangaId) as
      | Record<string, unknown>
      | undefined;
    return row ? toProgress(row) : null;
  }

  clearProgress(mangaId: number): void {
    this.db.prepare("DELETE FROM progress WHERE manga_id = ?").run(mangaId);
  }

  setChaptersRead(mangaId: number, chapterIds: number[], read: boolean): void {
    const now = new Date().toISOString();
    const add = this.db.prepare("INSERT OR IGNORE INTO chapters_read (manga_id, chapter_id, read_at) VALUES (?, ?, ?)");
    const del = this.db.prepare("DELETE FROM chapters_read WHERE manga_id = ? AND chapter_id = ?");
    this.transaction(() => {
      for (const c of chapterIds) {
        if (read) add.run(mangaId, c, now);
        else del.run(mangaId, c);
      }
    });
  }

  readChapterIds(mangaId: number): number[] {
    return (
      this.db.prepare("SELECT chapter_id FROM chapters_read WHERE manga_id = ?").all(mangaId) as {
        chapter_id: number;
      }[]
    ).map((r) => r.chapter_id);
  }

  /** 18+ series are left out unless `includeAdult` is set (the 18+ lock is open, or a background check). */
  library(includeAdult = false): LibraryItem[] {
    // Most recently read first; never-read series after those, newest addition first.
    return this.libraryRows(includeAdult ? "1" : "l.adult = 0").sort((a, b) =>
      (b.progress?.updatedAt ?? "").localeCompare(a.progress?.updatedAt ?? "") || b.addedAt.localeCompare(a.addedAt),
    );
  }

  /** One library series (18+ or not), or null when it isn't in the library. */
  libraryItem(mangaId: number): LibraryItem | null {
    return this.libraryRows("l.manga_id = ?", mangaId)[0] ?? null;
  }

  private libraryRows(where: string, id?: number): LibraryItem[] {
    const one = id === undefined ? [] : [id];
    // Each series comes with your place and whether that place's chapter is finished.
    const rows = this.db
      .prepare(
        `SELECT l.*, p.chapter_id, p.chapter_number, p.chapter_name, p.page_index, p.page_offset, p.updated_at, p.page_count,
                EXISTS (SELECT 1 FROM chapters_read c WHERE c.manga_id = p.manga_id AND c.chapter_id = p.chapter_id) AS place_read
         FROM library l LEFT JOIN progress p ON p.manga_id = l.manga_id WHERE ${where}`,
      )
      .all(...one) as Record<string, unknown>[];
    const maxRead = new Map<string, number>();
    if (id === undefined) for (const r of this.db.prepare("SELECT title_key, MAX(chapter_number) AS n FROM read_numbers GROUP BY title_key").all() as { title_key: string; n: number }[]) maxRead.set(r.title_key, r.n);
    const shelves = new Map<number, number[]>();
    for (const r of this.db.prepare(`SELECT manga_id, category_id FROM library_categories ${id === undefined ? "" : "WHERE manga_id = ?"}`).all(...one) as { manga_id: number; category_id: number }[]) {
      const list = shelves.get(r.manga_id);
      if (list) list.push(r.category_id);
      else shelves.set(r.manga_id, [r.category_id]);
    }
    const lastUpdate = new Map<string, string>();
    for (const r of this.db.prepare("SELECT title, MAX(detected_at) AS at FROM updates GROUP BY title").all() as { title: string; at: string }[]) {
      const k = normalizeTitle(r.title);
      if (r.at > (lastUpdate.get(k) ?? "")) lastUpdate.set(k, r.at);
    }
    return rows.map<LibraryItem>((row) => {
      const mangaId = row.manga_id as number;
      const numbers = JSON.parse(row.chapter_numbers as string) as number[];
      const progress = row.chapter_id == null ? null : toProgress(row);
      const numbered = numbers.filter((n) => n >= 0);
      // A chapter counts as read once you've moved past it: everything below the one you're on,
      // plus the one you're on if you finished it, and anything up to the furthest chapter you've finished
      // (on any source of the series), even if your saved place has been left behind it.
      const key = normalizeTitle(row.title as string);
      const furthest = key ? ((id === undefined ? maxRead.get(key) : this.furthestRead(key)) ?? -Infinity) : -Infinity;
      const placeRead = !!progress && row.place_read === 1;
      // One chapter, though a site may list several copies of it.
      const single = numbers.length === 1 || (numbered.length === numbers.length && new Set(numbers).size === 1);
      const lastDone = Math.max(
        furthest,
        progress
          ? placeRead
            ? progress.chapterNumber
            : progress.chapterNumber - 1e-6
          : -Infinity,
      );
      return {
        mangaId,
        sourceId: row.source_id as string,
        sourceName: (row.source_name as string | null) ?? null,
        title: row.title as string,
        addedAt: row.added_at as string,
        adult: row.adult === 1,
        progress,
        latestNumber: numbered.length ? Math.max(...numbered) : null,
        pages: progress && single ? { read: placeRead || (progress.chapterNumber >= 0 && progress.chapterNumber <= furthest), page: progress.pageIndex + 1, of: progress.pageCount } : null,
        chapterCount: numbers.length,
        openChapterId: progress && !placeRead && (progress.chapterNumber < 0 || progress.chapterNumber > furthest) ? progress.chapterId : null,
        readThrough: Number.isFinite(lastDone) ? Math.floor(lastDone + 1e-3) : null,
        unread: row.checked_at ? numbered.filter((n) => n > lastDone).length : null,
        categories: shelves.get(mangaId) ?? [],
        genres: this.shownTags(row.title as string, JSON.parse(row.genres as string) as string[]),
        updatedAt: (key && lastUpdate.get(key)) || null,
      };
    });
  }
}

function toProgress(row: Record<string, unknown>): Progress {
  return {
    mangaId: row.manga_id as number,
    chapterId: row.chapter_id as number,
    chapterNumber: row.chapter_number as number,
    chapterName: row.chapter_name as string,
    pageIndex: row.page_index as number,
    pageOffset: row.page_offset as number,
    pageCount: (row.page_count as number | null) ?? null,
    updatedAt: row.updated_at as string,
  };
}
