import { useEffect, useRef, useState } from "react";
import { thumbnailUrl, type SeriesGroup } from "./api";

/**
 * Which covers load when. Over plain http a browser fetches six things at a time from the NAS, first come first
 * served, so the covers you're looking at mustn't queue behind ones you've scrolled past or not reached yet.
 */

/** Covers on (or almost on) screen that haven't arrived. */
const wanted = new Set<Element>();

const onNear = new WeakMap<Element, (near: boolean) => void>();
let watcher: IntersectionObserver | null = null;
function watch(el: Element, tell: (near: boolean) => void): () => void {
  watcher ??= new IntersectionObserver((entries) => entries.forEach((e) => onNear.get(e.target)?.(e.isIntersecting)), { rootMargin: "500px" });
  onNear.set(el, tell);
  watcher.observe(el);
  return () => {
    onNear.delete(el);
    watcher!.unobserve(el);
  };
}

/** For a grid cover: load it only while it's near the screen, and drop the request if it leaves before it arrives. */
export function useCoverTurn(done: boolean) {
  const ref = useRef<HTMLImageElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || done) return;
    const stop = watch(el, (is) => {
      if (is) wanted.add(el);
      else {
        wanted.delete(el);
        pump();
      }
      setNear(is);
    });
    return () => {
      stop();
      wanted.delete(el);
      pump();
    };
  }, [done]);
  return [ref, near || done] as const;
}

const warmed = new Set<string>();
let waiting: string[] = [];
let running = 0;
function pump() {
  while (running < 4 && waiting.length > 0 && wanted.size === 0) {
    const url = waiting.shift()!;
    running++;
    warmed.add(url);
    const img = new Image();
    (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = "low";
    img.decoding = "async";
    const done = () => {
      running--;
      pump();
    };
    img.onload = done;
    img.onerror = done;
    img.src = url;
  }
}

/**
 * Loads covers into the browser's cache ahead of their cards, whenever none on screen are still loading: a few
 * at a time, low priority, each once per tab.
 */
export function warmCovers(groups: SeriesGroup[]): void {
  const queued = new Set(waiting);
  for (const g of groups) {
    const id = g.cover ?? g.hits[0]?.mangaId;
    if (id === undefined) continue;
    const url = thumbnailUrl(id);
    if (!warmed.has(url) && !queued.has(url)) waiting.push(url);
  }
  // Older lists' leftovers go first.
  waiting = waiting.slice(-300);
  pump();
}
