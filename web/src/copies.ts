import type { ChapterInfo, SeriesData } from "./api";

/**
 * Some sources list a chapter more than once: MangaFire has an "official" copy and a fan translation of the
 * same chapter, told apart by the scanlator field ("official" or the group). By default one copy per chapter
 * number is shown, the official one first; you can pick another group, or show every copy.
 */
export const copyKey = (scanlator: string | null) => (scanlator ?? "").trim().toLowerCase();

/** The groups that have chapters here, when some chapter number is listed more than once (else empty). */
export function copyGroups(chapters: ChapterInfo[]): { key: string; label: string; count: number }[] {
  const seen = new Set<number>();
  let dupes = false;
  for (const c of chapters) {
    if (c.chapterNumber < 0) continue;
    if (seen.has(c.chapterNumber)) dupes = true;
    seen.add(c.chapterNumber);
  }
  if (!dupes) return [];
  const counts = new Map<string, { label: string; count: number }>();
  for (const c of chapters) {
    const k = copyKey(c.scanlator);
    const g = counts.get(k) ?? { label: c.scanlator?.trim() ?? "", count: 0 };
    g.count++;
    counts.set(k, g);
  }
  const hasOfficial = counts.has("official");
  return [...counts.entries()]
    .map(([key, g]) => ({
      key,
      label: key === "official" ? "Official" : key === "" ? (hasOfficial ? "Not official" : "No group") : g.label,
      count: g.count,
    }))
    .sort((a, b) => (a.key === "official" ? -1 : b.key === "official" ? 1 : b.count - a.count));
}

/** The group shown when you haven't picked one: official when there is one, else the biggest group. */
export function defaultCopy(chapters: ChapterInfo[]): string | null {
  const g = copyGroups(chapters);
  return g.length === 0 ? null : g[0].key;
}

/**
 * One copy per chapter number (the picked group's, else the first listed), unless `pref` is "all". A chapter
 * read under another copy counts as read, and your place on a hidden copy moves to the one shown.
 */
export function applyCopies(data: SeriesData): SeriesData {
  const pref = data.copyPref ?? defaultCopy(data.chapters);
  if (pref === null || pref === "all") return data;
  const byNumber = new Map<number, ChapterInfo[]>();
  for (const c of data.chapters) if (c.chapterNumber >= 0) byNumber.set(c.chapterNumber, [...(byNumber.get(c.chapterNumber) ?? []), c]);
  const read = new Set(data.readChapterIds);
  const extraRead: number[] = [];
  const swap = new Map<number, number>();
  const chapters = data.chapters.filter((c) => {
    if (c.chapterNumber < 0) return true;
    const group = byNumber.get(c.chapterNumber)!;
    if (group.length === 1) return true;
    const shown = group.find((x) => copyKey(x.scanlator) === pref) ?? group[0];
    if (shown.id !== c.id) {
      swap.set(c.id, shown.id);
      if (read.has(c.id)) extraRead.push(shown.id);
      return false;
    }
    return true;
  });
  if (chapters.length === data.chapters.length) return data;
  const progress = data.progress && swap.has(data.progress.chapterId) ? { ...data.progress, chapterId: swap.get(data.progress.chapterId)! } : data.progress;
  return { ...data, chapters, progress, readChapterIds: [...new Set([...data.readChapterIds, ...extraRead])] };
}
