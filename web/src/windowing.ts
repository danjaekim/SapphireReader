import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Rows drawn or left out together. */
export const CHUNK = 40;
/** Extra pixels drawn above and below what's on screen. */
const MARGIN = 800;
/** Row height assumed until real ones have been measured. */
const GUESS = 46;

/** Part of a long list: rows to draw, or (with a height) a gap standing in for them. */
export interface Block {
  start: number;
  end: number;
  gap?: number;
}

/**
 * Splits a list of `count` rows into drawn blocks and gaps, for the part between `from` and `to` pixels
 * from its top. `heights` holds the chunks measured so far; the others use `row` per row. `keep` is a row
 * that's always drawn (the one with keyboard focus).
 */
export function blocksFor(count: number, heights: ReadonlyMap<number, number>, row: number, from: number, to: number, keep = -1): Block[] {
  const out: Block[] = [];
  let y = 0;
  for (let start = 0; start < count; start += CHUNK) {
    const end = Math.min(count, start + CHUNK);
    const height = heights.get(start) ?? (end - start) * row;
    const drawn = (y < to && y + height > from) || (keep >= start && keep < end);
    y += height;
    const last = out.at(-1);
    if (last && drawn === (last.gap === undefined)) {
      last.end = end;
      if (last.gap !== undefined) last.gap += height;
    } else out.push(drawn ? { start, end } : { start, end, gap: height });
  }
  return out;
}

/**
 * Draws only the rows near the screen of a long list, whether the page or the list itself scrolls. Each
 * drawn row needs `data-row={index}`. `order` names the current order and filter: measured heights are
 * dropped when it changes.
 */
export function useWindowedRows(ref: RefObject<HTMLElement | null>, count: number, order: string): Block[] {
  const heights = useRef(new Map<number, number>());
  const row = useRef(GUESS);
  const seen = useRef(order);
  if (seen.current !== order) {
    seen.current = order;
    heights.current = new Map();
  }
  const long = count > CHUNK * 2;
  const compute = (): Block[] => {
    const list = ref.current;
    if (!long) return count ? [{ start: 0, end: count }] : [];
    // Not on the page yet: the first rows, corrected before anything is painted.
    if (!list) return blocksFor(count, heights.current, row.current, 0, MARGIN);
    const box = list.getBoundingClientRect();
    const top = box.top - list.scrollTop;
    const from = Math.max(0, box.top) - top - MARGIN;
    const to = Math.min(window.innerHeight, box.bottom) - top + MARGIN;
    const focused = list.contains(document.activeElement) ? document.activeElement!.closest<HTMLElement>("[data-row]") : null;
    return blocksFor(count, heights.current, row.current, from, to, focused ? Number(focused.dataset.row) : -1);
  };
  const [, redraw] = useState(0);
  const blocks = compute();
  const drawn = useRef("");
  drawn.current = signature(blocks);

  // Measure what was drawn, so gaps take up exactly the room of the rows they replace.
  useLayoutEffect(() => {
    const list = ref.current;
    if (!long || !list) return;
    let rows = 0;
    let total = 0;
    for (const b of blocks) {
      if (b.gap !== undefined) continue;
      for (let start = b.start; start < b.end; start += CHUNK) {
        const end = Math.min(count, start + CHUNK);
        const first = list.querySelector(`[data-row="${start}"]`);
        const last = list.querySelector(`[data-row="${end - 1}"]`);
        if (!first || !last) continue;
        const height = last.getBoundingClientRect().bottom - first.getBoundingClientRect().top;
        heights.current.set(start, height);
        rows += end - start;
        total += height;
      }
    }
    if (rows > 0) row.current = total / rows;
    if (signature(compute()) !== drawn.current) redraw((n) => n + 1);
  });

  useLayoutEffect(() => {
    if (!long) return;
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => signature(latest.current()) !== drawn.current && redraw((n) => n + 1));
    };
    const resized = () => {
      heights.current = new Map();
      check();
    };
    // Scroll events don't bubble, but they can be caught on the way down: this sees the page and the list.
    document.addEventListener("scroll", check, { capture: true, passive: true });
    window.addEventListener("resize", resized);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", check, { capture: true });
      window.removeEventListener("resize", resized);
    };
  }, [long]);
  const latest = useRef(compute);
  latest.current = compute;
  return blocks;
}

/** Which rows are drawn (gap heights changing alone doesn't need a redraw). */
const signature = (blocks: Block[]) => blocks.map((b) => (b.gap === undefined ? `${b.start}-${b.end}` : "")).join();
