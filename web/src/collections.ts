import { series, type SeriesData } from "./api";
import { applyCopies } from "./copies";

/** The chapter to open for an entry: where you left off, else the first unread one, else the first. */
export function chapterToOpen(d: SeriesData): number | null {
  const chapters = applyCopies(d).chapters;
  const read = new Set(d.readChapterIds ?? []);
  const at = d.progress && !read.has(d.progress.chapterId) ? chapters.find((c) => c.id === d.progress!.chapterId) : undefined;
  return (at ?? chapters.find((c) => !read.has(c.id)) ?? chapters[0])?.id ?? null;
}
export async function openEntry(mangaId: number): Promise<number> {
  const id = chapterToOpen(await series(mangaId));
  if (id === null) throw new Error("This entry has no pages on its source.");
  return id;
}

/** "Part 2" for a number, else the label itself ("After"); a compilation says what it covers. */
export const entryLabel = (e: { label: string; kind: string }) =>
  e.kind === "part" ? `Part ${e.label}` : e.kind === "comp" && /\d/.test(e.label) ? `Parts ${e.label}` : e.label;

/** The entries by number of parts, compilations not counted. */
export const partsOf = <T extends { kind: string }>(entries: T[]) => entries.filter((e) => e.kind !== "comp");
