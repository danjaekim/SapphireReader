/**
 * Chapters listed more than once (MangaFire's "official" copy and a fan translation of the same number): keeps
 * one per number, from the group you picked for the series (`chapter_copies.<id>`), else "official", else the
 * first listed. "all" keeps every copy. The web app has the same rule in web/src/copies.ts.
 */
export function oneCopyEach<T extends { id: number; chapterNumber: number; scanlator: string | null }>(chapters: T[], pref: string | null): T[] {
  if (pref === "all") return chapters;
  const key = (s: string | null) => (s ?? "").trim().toLowerCase();
  const byNumber = new Map<number, T[]>();
  for (const c of chapters) if (c.chapterNumber >= 0) byNumber.set(c.chapterNumber, [...(byNumber.get(c.chapterNumber) ?? []), c]);
  const want = pref ?? "official";
  return chapters.filter((c) => {
    const group = c.chapterNumber >= 0 ? byNumber.get(c.chapterNumber)! : [c];
    if (group.length === 1) return true;
    return (group.find((x) => key(x.scanlator) === want) ?? group[0]).id === c.id;
  });
}
