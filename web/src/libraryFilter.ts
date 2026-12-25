import { canonKey, canonLabel } from "./genres";

/** What the Library page needs to know about a series to filter and sort it (a part of LibraryItem). */
export interface FilterableItem {
  mangaId: number;
  title: string;
  sourceId: string;
  sourceName: string | null;
  genres?: string[];
  progress: unknown;
  readThrough?: number | null;
  unread: number | null;
  /** When a new chapter was last found, if one has been since the series was added. */
  updatedAt?: string | null;
}

export type ReadingState = "unread" | "new" | "done";
export const READING_STATES: { id: ReadingState; label: string }[] = [
  { id: "unread", label: "Unread" },
  { id: "new", label: "Not started" },
  { id: "done", label: "Caught up" },
];

export interface LibraryFilters {
  /** From any of these sources (none: all). */
  sources: string[];
  /** Having every one of these tags. */
  tags: string[];
  state: ReadingState | null;
}

/** The filters kept in the Library page's address, so Back and reload bring them back. */
export function filtersFrom(params: URLSearchParams): LibraryFilters {
  const state = params.get("show");
  return {
    sources: params.getAll("source"),
    tags: params.getAll("tag"),
    state: READING_STATES.some((s) => s.id === state) ? (state as ReadingState) : null,
  };
}

export const filterParams = (f: LibraryFilters) => ({ source: f.sources, tag: f.tags, show: f.state });

export interface FilterChoice {
  id: string;
  label: string;
  count: number;
}

/** The sources and tags of these series, with how many have each. Sources by name, tags most used first. */
export function choicesOf(items: FilterableItem[]): { sources: FilterChoice[]; tags: FilterChoice[] } {
  const sources = new Map<string, FilterChoice>();
  const tags = new Map<string, FilterChoice>();
  const add = (map: Map<string, FilterChoice>, id: string, label: string) => {
    const c = map.get(id);
    if (c) c.count++;
    else map.set(id, { id, label, count: 1 });
  };
  for (const i of items) {
    add(sources, i.sourceId, i.sourceName ?? "Unknown source");
    for (const [key, name] of new Map((i.genres ?? []).map((g) => [canonKey(g), g]))) add(tags, key, canonLabel(name));
  }
  return {
    sources: [...sources.values()].sort((a, b) => a.label.localeCompare(b.label)),
    tags: [...tags.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
  };
}

/**
 * Drops filters nothing in the list has: a source since moved away from, or an 18+ one in an old address
 * while 18+ mode is locked (whose name mustn't show either).
 */
export function knownFilters(f: LibraryFilters, choices: ReturnType<typeof choicesOf>): LibraryFilters {
  return {
    sources: f.sources.filter((id) => choices.sources.some((c) => c.id === id)),
    tags: f.tags.filter((id) => choices.tags.some((c) => c.id === id)),
    state: f.state,
  };
}

export function matchesFilters(i: FilterableItem, f: LibraryFilters): boolean {
  if (f.sources.length > 0 && !f.sources.includes(i.sourceId)) return false;
  if (f.tags.length > 0) {
    const has = new Set((i.genres ?? []).map(canonKey));
    if (!f.tags.every((t) => has.has(t))) return false;
  }
  if (f.state === "unread") return (i.unread ?? 0) > 0;
  if (f.state === "done") return i.unread === 0;
  if (f.state === "new") return !i.progress && (i.readThrough ?? null) === null;
  return true;
}

export type LibSort = "recent" | "updated" | "unread" | "title";
export const LIB_SORTS: { id: LibSort; label: string }[] = [
  { id: "recent", label: "Recently read" },
  { id: "updated", label: "Recently updated" },
  { id: "unread", label: "Most unread" },
  { id: "title", label: "Title A–Z" },
];

/** The server lists most recently read first, which every sort falls back to for ties. */
export function sortLibrary<T extends FilterableItem>(items: T[], sort: LibSort): T[] {
  const list = [...items];
  if (sort === "updated") list.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  if (sort === "unread") list.sort((a, b) => (b.unread ?? 0) - (a.unread ?? 0));
  if (sort === "title") list.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  return list;
}
