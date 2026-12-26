import { rawTitleKey } from "./search.js";
import { looksCluttered, tidyTitle } from "./titles.js";

/**
 * Doujin collections: working out from names alone which separately listed works are parts of one series
 * ("[Circle (Artist)] Title 2 | English Title 2 [English]"). Different works, unlike merges (one work, several
 * listings). Pure functions; finding the candidates and saving the result is routes/collections.ts.
 */

/** Where an entry stands: a numbered part, a compilation of parts, or an extra (After, side story). */
export interface Place {
  kind: "part" | "extra" | "comp";
  /** Part number; for a compilation the first and last part it covers, when its name says. */
  from: number | null;
  to: number | null;
  /** Order within the collection. */
  sort: number;
}

const COMP_WORDS = "soushuuhen|soushuhen|compilation|collection|omnibus|collected|complete edition|総集編";
const EXTRA_WORDS = "after(?: story)?|extra|omake|bangaihen|epilogue|prologue|side story|番外編|おまけ";
const WORD_PARTS: Record<string, number> = {
  zenpen: 1, joukan: 1, chuuhen: 2, kouhen: 2, gekan: 2, 前編: 1, 後編: 2, 上: 1, 下: 2,
  i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9,
  one: 1, two: 2, three: 3, four: 4, five: 5, first: 1, second: 2, third: 3,
};
const PART_WORD = "(?:chapters?|ch|volumes?|vol|parts?|pt|episodes?|ep|no|dai|sono)\\.?";
const JP_COUNTER = "(?:\\s*-?\\s*(?:wa|kan|hen|話|巻))?";
/** Above this it's a year or a room number, not a part. */
const MAX_PART = 199;

/** Reads a label ("2", "1–3", "After", "2 After", "Compilation") as a place. Labels can be typed by hand. */
export function placeOf(label: string): Place {
  const l = label.trim();
  const range = /^(\d+(?:\.\d+)?)\s*[-–—~〜+&]\s*(\d+(?:\.\d+)?)$/.exec(l);
  if (range && Number(range[2]) > Number(range[1])) return { kind: "comp", from: Number(range[1]), to: Number(range[2]), sort: 1e6 + Number(range[1]) };
  if (/^\d+(?:\.\d+)?$/.test(l)) return { kind: "part", from: Number(l), to: Number(l), sort: Number(l) };
  if (new RegExp(`^(?:${COMP_WORDS})$`, "i").test(l)) return { kind: "comp", from: null, to: null, sort: 2e6 };
  const after = /^(\d+(?:\.\d+)?)\s+\S/.exec(l);
  if (/^prologue$/i.test(l)) return { kind: "extra", from: null, to: null, sort: -1 };
  return { kind: "extra", from: null, to: null, sort: after ? Number(after[1]) + 0.5 : 1e5 };
}

export interface Reading {
  /** The name without its part ("summer sea"), as a title key. */
  base: string;
  /** The same, as written. */
  name: string;
  /** "2", "1–3", "After", "Compilation", or "" for a name with no part in it. */
  label: string;
  /** From cutting off a subtitle: only counts against a name that says the base outright. */
  weak: boolean;
}

const trimName = (s: string) => s.replace(/[\s,;:|#~〜\-–—]+$/, "").trim();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
const okBase = (base: string) => base.replace(/\s+/g, "").length >= (/[^\x00-\x7f]/.test(base) ? 2 : 3) && !/^[\d ]+$/.test(base);
const keyOf = (name: string) => rawTitleKey(name).replace(/^(?:the|a|an) (?=\S)/, "");

/** Every way to read one name as "base + part". */
function readName(name: string): Reading[] {
  const out: Reading[] = [];
  const add = (n: string, label: string, weak = false) => {
    const base = keyOf(n);
    if (okBase(base) && !out.some((r) => r.base === base)) out.push({ base, name: trimName(n), label, weak });
  };
  const s = name.replace(/[!?！？。.…♡♥☆★]+$/u, "").trim();
  add(s, "");

  const number = (text: string): { rest: string; label: string } | null => {
    const m = new RegExp(`^(.*?)(?:[\\s:,~〜\\-–—(]+${PART_WORD}|[\\s:,~〜\\-–—(]*#|[\\s:,~〜(]+|(?<=[^\\x00-\\x7f]))\\s*(\\d+(?:\\.\\d+)?)(?:\\s*[-–—~〜+&]\\s*(\\d+(?:\\.\\d+)?))?${JP_COUNTER}\\)?$`, "i").exec(text);
    if (m && trimName(m[1]) && Number(m[2]) <= MAX_PART && (!m[3] || Number(m[3]) <= MAX_PART)) {
      return { rest: trimName(m[1]), label: m[3] && Number(m[3]) > Number(m[2]) ? `${Number(m[2])}–${Number(m[3])}` : String(Number(m[2])) };
    }
    const w = new RegExp(`^(.*?)[\\s:,~〜\\-–—(]+(?:(zenpen|joukan|chuuhen|kouhen|gekan|前編|後編|上|下|i{1,3}|iv|vi{0,3}|ix)|${PART_WORD}\\s+(one|two|three|four|five)|(first|second|third) part)\\)?$`, "i").exec(text);
    if (w && trimName(w[1])) return { rest: trimName(w[1]), label: String(WORD_PARTS[(w[2] ?? w[3] ?? w[4]).toLowerCase()]) };
    return null;
  };

  const n = number(s);
  if (n) add(n.rest, n.label);
  const word = new RegExp(`^(.*?)[\\s:,~〜\\-–—(]+(?:(${COMP_WORDS})|(${EXTRA_WORDS}))\\)?$`, "i").exec(s);
  if (word && trimName(word[1])) {
    const inner = number(trimName(word[1]));
    if (word[2]) {
      add(trimName(word[1]), "Compilation");
      if (inner) add(inner.rest, inner.label.includes("–") ? inner.label : "Compilation");
    } else {
      add(trimName(word[1]), cap(word[3]));
      if (inner) add(inner.rest, `${inner.label} ${cap(word[3])}`);
    }
  }
  // "Title 2 ~Subtitle~", "Title: Subtitle", "Title -Subtitle-".
  const sub = /^(.{3,}?)(?:\s*[:：]\s+|\s+[~〜–—-]\s*|\s*[~〜])(.+)$/.exec(s);
  if (sub) {
    const inner = number(sub[1]);
    if (inner) add(inner.rest, inner.label);
    else add(sub[1], "Side story", true);
  }
  return out;
}

const NOT_CREATOR = /^(?:english|eng|digital|decensored|uncensored|censored|colou?ri?z?e?d|full colou?r|ongoing|complete|raw|textless|various|unknown|anonymous|n\/a|chinese|japanese|korean|pixiv|fanbox|patreon|c\d{2,3}|comic\b.*|.*\d{4}[-.]\d\d.*)$/i;
export function creatorKeys(names: (string | null | undefined)[]): Set<string> {
  return new Set(names.flatMap((n) => (n ?? "").split(/\s*[,、，]\s*/)).filter((n) => !NOT_CREATOR.test(n.trim())).map(rawTitleKey).filter((k) => k.length >= 2));
}

/** The circle and artist a title names: "[Circle (Artist)] Title" up front, or "Title (Artist)" at the end. */
export function creatorsIn(title: string): { front: string[]; end: string[] } {
  const front = /^\s*(?:[(（][^)）]*[)）]\s*)*[[【]([^\]】]+)[\]】]/.exec(title);
  const bare = title.replace(/\[[^\]]*\]|\{[^}]*\}|【[^】]*】/g, " ").trim();
  const end = /\S\s*\(([^()]+)\)\s*$/.exec(bare);
  const split = (s: string) => s.split(/[()（）,、，]/).map((x) => x.trim()).filter((x) => x && !NOT_CREATOR.test(x));
  // "(Part 2)" at the end is a part, not a person.
  return { front: front ? split(front[1]) : [], end: end && !/\d/.test(end[1]) && !new RegExp(`^(?:${COMP_WORDS}|${EXTRA_WORDS})$`, "i").test(end[1].trim()) ? split(end[1]) : [] };
}

export function readTitle(title: string): Reading[] {
  // "| " and " / " part two names of one work; the "(Artist)" and notes at the end of each come off, a "(2)" stays.
  const bare = title
    .replace(/\[[^\]]*\]|\{[^}]*\}|【[^】]*】/g, " ")
    .replace(/^\s*(?:[(（][^)）]*[)）]\s*)+(?=\S)/, " ")
    .replace(/\s+/g, " ")
    .trim();
  const names = bare.split(/\s+[|/｜]\s+/).filter(Boolean);
  const out: Reading[] = [];
  for (const n of names) {
    // A part in parentheses would be taken for a note by the tidier: read it before tidying.
    const kept = n.replace(new RegExp(`\\(\\s*((?:${PART_WORD}\\s*)?\\d+(?:\\s*[-–~]\\s*\\d+)?|${COMP_WORDS}|${EXTRA_WORDS})\\s*\\)`, "gi"), " $1");
    const tidy = looksCluttered(kept) || /\([^()]*\)\s*$/.test(kept) ? tidyTitle(`${kept} [x]`) : kept;
    for (const r of readName(tidy === `${kept} [x]` ? kept : tidy)) if (!out.some((x) => x.base === r.base)) out.push(r);
  }
  return out;
}

export interface Candidate {
  mangaId: number;
  title: string;
}
export interface Found<T extends Candidate> {
  entry: T;
  label: string;
}

/**
 * The candidates that belong with `self`, itself included. They share a base name with it, or with one that
 * does (a listing with both names links the Japanese-only and English-only ones). One that names other people
 * than `creators` stays out, so a same-named work by someone else isn't pulled in.
 */
export function relatedTo<T extends Candidate>(self: T, candidates: T[], creators: Set<string>): { name: string; found: Found<T>[] } {
  const all = [self, ...candidates.filter((c) => c.mangaId !== self.mangaId)].map((entry) => ({ entry, readings: readTitle(entry.title) }));
  const mine = new Set([...creators, ...creatorKeys(creatorsIn(self.title).front)]);
  const myEnd = creatorKeys(creatorsIn(self.title).end);
  const allowed = all.filter((x) => {
    if (x.entry === self) return true;
    const named = creatorsIn(x.entry.title);
    const front = creatorKeys(named.front);
    const end = creatorKeys(named.end);
    if (mine.size === 0) return true;
    if (front.size > 0) return [...front, ...end].some((k) => mine.has(k));
    // Only something in parentheses at the end: the artist, or what it's a parody of (then like this one's).
    return end.size === 0 || [...end].some((k) => mine.has(k) || myEnd.has(k));
  });
  const group = [allowed[0]];
  for (let i = 0; i < group.length; i++) {
    for (const x of allowed) {
      if (group.includes(x)) continue;
      if (x.readings.some((r) => group[i].readings.some((o) => o.base === r.base && !(o.weak && r.weak)))) group.push(x);
    }
  }
  const count = new Map<string, number>();
  for (const x of group) for (const r of x.readings) count.set(r.base, (count.get(r.base) ?? 0) + 1);
  const best = (rs: Reading[]) => [...rs].sort((a, b) => count.get(b.base)! - count.get(a.base)! || Number(a.weak) - Number(b.weak) || a.base.length - b.base.length)[0];
  const found = group.map((x) => ({ entry: x.entry, label: best(x.readings)?.label || "1" }));
  // The name people would call it: the shared base, in the script and language the tidier would pick.
  const top = Math.max(...count.values(), 0);
  const names = group.flatMap((x) => x.readings).filter((r) => count.get(r.base)! >= Math.max(2, top / 2));
  const shown = tidyTitle(self.title);
  const name =
    [...names].sort((a, b) => Number(keyOf(shown).startsWith(b.base)) - Number(keyOf(shown).startsWith(a.base)) || count.get(b.base)! - count.get(a.base)!)[0]?.name ??
    best(all[0].readings)?.name ??
    shown;
  return { name, found };
}

export interface Item {
  mangaId: number;
  title: string;
  sourceId: string;
  sourceName: string;
  label: string;
  /** Set once you've arranged the collection: where it goes, and which listings were put together. */
  pos: number | null;
}
export interface Slot<T extends Item = Item> {
  label: string;
  place: Place;
  items: T[];
  pos: number | null;
}

/**
 * Entries in reading order, several uploads of one part sharing a spot: the same part number, the same name
 * (as `sameWork` sees it, merges included), or put together by you. Compilations come last. Ones found after
 * you arranged a collection slot in by their part.
 */
export function slotsOf<T extends Item>(items: T[], sameWork: (title: string) => string): Slot<T>[] {
  const slots: Slot<T>[] = [];
  const nameKeys = (t: string) => new Set([sameWork(t), ...readTitle(t).filter((r) => !r.label).map((r) => r.base)]);
  for (const it of [...items].sort((a, b) => (a.pos ?? Infinity) - (b.pos ?? Infinity))) {
    const place = placeOf(it.label);
    const same = slots.find((s) => {
      if (s.pos !== null && it.pos !== null) return s.pos === it.pos;
      if (s.label.toLowerCase() !== it.label.toLowerCase()) return false;
      if (place.kind === "part" || (place.kind === "comp" && place.from !== null)) return true;
      const mine = nameKeys(it.title);
      return s.items.some((o) => [...nameKeys(o.title)].some((k) => mine.has(k)));
    });
    if (same) same.items.push(it);
    else slots.push({ label: it.label, place, items: [it], pos: it.pos });
  }
  const placed = slots.filter((s) => s.pos !== null);
  for (const s of slots.filter((x) => x.pos === null).sort((a, b) => a.place.sort - b.place.sort)) {
    let at = 0;
    placed.forEach((p, i) => {
      if (p.place.sort <= s.place.sort) at = i + 1;
    });
    placed.splice(at, 0, s);
  }
  return [...placed.filter((s) => s.place.kind !== "comp"), ...placed.filter((s) => s.place.kind === "comp")];
}

/** What comes after an entry: the next one in order; after a compilation, the first part it doesn't cover. Never a compilation. */
export function nextSlot<S extends Slot>(slots: S[], from: S): S | null {
  const order = slots.filter((s) => s.place.kind !== "comp");
  if (from.place.kind !== "comp") return order[order.indexOf(from) + 1] ?? null;
  if (from.place.to === null) return null;
  return order.find((s) => s.place.sort > from.place.to!) ?? null;
}
