import type { LibraryItem } from "./api";

export function ago(iso: string | null): string {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 1440) return `${Math.round(mins / 60)} h ago`;
  return `${Math.round(mins / 1440)} d ago`;
}

/** The bar and text for how far you are in a library series: by chapters, or by pages when it has only one. */
export function placeOf(item: LibraryItem): { pct: number; text: string } | null {
  const p = item.progress;
  if (!p) return null;
  if (item.pages) {
    const { read, page, of } = item.pages;
    if (read) return { pct: 100, text: "Read" };
    return { pct: of ? Math.min(100, Math.round((page / of) * 100)) : 0, text: `Page ${page}${of ? ` of ${of}` : ""}` };
  }
  // Your saved place can lag behind chapters you've already finished, so show whichever is further.
  const at = Math.max(p.chapterNumber, item.readThrough ?? -1);
  return {
    pct: item.latestNumber ? Math.min(100, Math.round((Math.max(at, 0) / item.latestNumber) * 100)) : 0,
    text: `${at >= 0 ? chapterText(at) : p.chapterName}${item.latestNumber ? ` of ${Math.floor(item.latestNumber)}` : ""}`,
  };
}

export function chapterText(n: number): string {
  return `Ch. ${Number.isInteger(n) ? n : n.toFixed(1)}`;
}

/** "today", "3 days ago", "2 weeks ago" within a month; a short date after that. */
/** "ON_HIATUS" / "On_hiatus" -> "On hiatus"; "PUBLISHING_FINISHED" -> "Publishing finished". */
export function statusLabel(raw: string): string {
  const s = raw.replace(/[_\s]+/g, " ").trim().toLowerCase();
  if (!s || s === "unknown") return "Unknown";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function chapterDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(new Date()) - startOf(d)) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 14) return "last week";
  if (days < 31) return `${Math.floor(days / 7)} weeks ago`;
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

/**
 * A chapter's name without the chapter number it repeats: "Ch. 434 - Unholy Night" → "Unholy Night" (display only).
 * Handles Chapter/Ch./Chap./Episode/Ep./#, a bare "434 - ", and any of - – — : | . as the separator. A volume in front
 * stays ("Vol. 3 Ch. 12 - Name" → "Vol. 3 - Name"). Left alone: a name that is only the number, one with a different
 * number (sites that restart per season), and one where nothing readable would be left ("Chapter 12 (2)").
 */
export function chapterName(name: string, number: number): string {
  const full = name.trim();
  const m = /^(?:(vol(?:ume)?\.?\s*\d+)[\s,:|–—-]*)?(chapter|chap|ch|episode|ep|#)?[.\s]*(\d+(?:\.\d+)?)(?![\d\p{L}])(\s*[-–—:|.]+\s*|\s+|(?=[[(]))(.+)$/iu.exec(full);
  if (!m || Number(m[3]) !== number) return full;
  const [, volume, word, , gap, rest] = m;
  // "7 Days" is a name; "7 - Days" repeats the number.
  if (!word && !/[-–—:|.]/.test(gap)) return full;
  if (!/\p{L}/u.test(rest)) return full;
  return volume ? `${volume} - ${rest.trim()}` : rest.trim();
}

/** Whether a chapter's name says nothing beyond its number ("Chapter 152", "Ep. 7"). */
export const onlyNumber = (name: string) => /^(chapter|chap|ch|episode|ep|#)?[.\s]*\d+(\.\d+)?$/i.test(name.trim());
