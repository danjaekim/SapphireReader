import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Widths covers are made in: grid cards (sharp on a phone's screen) and the thumbnails in lists. */
export const COVER_WIDTHS = [480, 160] as const;
export type CoverWidth = (typeof COVER_WIDTHS)[number];

export interface Cover {
  bytes: Buffer;
  type: string;
  /** Changes when the picture does. */
  tag: string;
}

/** A small copy is used this long before the original is looked at again, in case the site changed it. */
const RECHECK_MS = 24 * 3600 * 1000;
const MAX_BYTES = 300 * 1024 * 1024;
/** Small copies made at once. More would keep the NAS's processor busy while pages are being read. */
const AT_ONCE = 2;

const digest = (bytes: Buffer) => createHash("sha1").update(bytes).digest("hex").slice(0, 16);

export const asCover = (bytes: Buffer, type: string): Cover => ({ bytes, type, tag: digest(bytes) });

type Resize = (bytes: Buffer, width: number) => Promise<Buffer>;

let loaded: Promise<Resize | null> | null = null;
/** sharp brings its own compiled part, which could be missing for a machine; covers then go out at full size. */
function loadResize(): Promise<Resize | null> {
  loaded ??= import("sharp").then(
    ({ default: sharp }) => {
      // Tuned for a small NAS: no memory held between pictures, one core each.
      sharp.cache(false);
      sharp.concurrency(1);
      return (bytes, width) => sharp(bytes, { limitInputPixels: 60_000_000 }).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
    },
    () => null,
  );
  return loaded;
}

interface Entry {
  /** The original's hash, which is also in the file's name. */
  tag: string;
  size: number;
  checkedAt: number;
}

/**
 * Small copies of covers, made once and kept on disk (`<id>-<width>-<original's hash>.webp`, the ones used
 * longest ago dropped when they take up too much). The file's date is when the original was last looked at.
 */
export class CoverCache {
  private index: Promise<Map<string, Entry>> | null = null;
  private bytes = 0;
  private readonly making = new Map<string, Promise<Cover | null>>();
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly dir: string,
    private readonly opts: { maxBytes?: number; resize?: Resize } = {},
  ) {}

  /** The cover at this width; `original` reads the full one (null: there is none). Full size when it can't be made smaller. */
  async get(id: number, width: CoverWidth, original: () => Promise<Cover | null>): Promise<Cover | null> {
    const key = `${id}-${width}`;
    const index = await (this.index ??= this.readIndex());
    const have = index.get(key);
    if (have) {
      const bytes = await readFile(this.file(key, have.tag)).catch(() => null);
      if (bytes) {
        index.delete(key);
        index.set(key, have);
        if (Date.now() - have.checkedAt > RECHECK_MS) void this.make(key, width, original).catch(() => null);
        return { bytes, type: "image/webp", tag: `${have.tag}-${width}` };
      }
      this.forget(index, key);
    }
    return this.make(key, width, original);
  }

  /** Whether there's a copy already (no look at the disk). */
  async has(id: number, width: CoverWidth): Promise<boolean> {
    return (await (this.index ??= this.readIndex())).has(`${id}-${width}`);
  }

  private make(key: string, width: number, original: () => Promise<Cover | null>): Promise<Cover | null> {
    const running = this.making.get(key);
    if (running) return running;
    const job = this.makeNow(key, width, original).finally(() => this.making.delete(key));
    this.making.set(key, job);
    return job;
  }

  private async makeNow(key: string, width: number, original: () => Promise<Cover | null>): Promise<Cover | null> {
    const full = await original();
    if (!full) return null;
    const index = await this.index!;
    const old = index.get(key);
    if (old?.tag === full.tag) {
      // Unchanged since last time.
      old.checkedAt = Date.now();
      await utimes(this.file(key, old.tag), new Date(), new Date()).catch(() => undefined);
      const bytes = await readFile(this.file(key, old.tag)).catch(() => null);
      if (bytes) return { bytes, type: "image/webp", tag: `${old.tag}-${width}` };
    }
    let small: Buffer;
    try {
      const resize = this.opts.resize ?? (await loadResize());
      if (!resize) return full;
      small = await this.limited(() => resize(full.bytes, width));
    } catch {
      return full; // Not a picture sharp can read.
    }
    try {
      mkdirSync(this.dir, { recursive: true });
      const file = this.file(key, full.tag);
      await writeFile(`${file}.tmp`, small);
      await rename(`${file}.tmp`, file);
      if (old && old.tag !== full.tag) void rm(this.file(key, old.tag), { force: true });
      if (index.has(key)) this.bytes -= index.get(key)!.size;
      index.delete(key);
      index.set(key, { tag: full.tag, size: small.length, checkedAt: Date.now() });
      this.bytes += small.length;
      this.trim(index);
    } catch {
      // A full disk: still worth sending.
    }
    return { bytes: small, type: "image/webp", tag: `${full.tag}-${width}` };
  }

  private trim(index: Map<string, Entry>): void {
    const max = this.opts.maxBytes ?? MAX_BYTES;
    if (this.bytes <= max) return;
    for (const key of [...index.keys()]) {
      if (this.bytes <= max * 0.9) break;
      this.forget(index, key);
    }
  }

  private forget(index: Map<string, Entry>, key: string): void {
    const e = index.get(key);
    if (!e) return;
    index.delete(key);
    this.bytes -= e.size;
    void rm(this.file(key, e.tag), { force: true }).catch(() => undefined);
  }

  private file(key: string, tag: string): string {
    return join(this.dir, `${key}-${tag}.webp`);
  }

  private async readIndex(): Promise<Map<string, Entry>> {
    const found: { key: string; entry: Entry }[] = [];
    for (const name of await readdir(this.dir).catch(() => [] as string[])) {
      const m = /^(\d+-\d+)-([0-9a-f]+)\.webp$/.exec(name);
      const info = m && (await stat(join(this.dir, name)).catch(() => null));
      if (m && info) found.push({ key: m[1], entry: { tag: m[2], size: info.size, checkedAt: info.mtimeMs } });
      else void rm(join(this.dir, name), { force: true }).catch(() => undefined);
    }
    found.sort((a, b) => a.entry.checkedAt - b.entry.checkedAt);
    this.bytes = found.reduce((n, f) => n + f.entry.size, 0);
    return new Map(found.map((f) => [f.key, f.entry]));
  }

  private async limited<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= AT_ONCE) await new Promise<void>((r) => this.waiting.push(r));
    else this.running++;
    try {
      return await job();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
