import { useDialog } from "./useDialog";
import { Loading } from "./Loading";
import { tidyTitle } from "./titles";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type TouchEvent } from "react";
import { chapterPages, saveProgress, series, seriesSaved, setLiked, setReaderPrefs, thumbnailUrl, type PrefsScope, type ReaderPrefs, type SeriesData } from "./api";
import { DownloadButton } from "./series/OneChapter";
import { applyCopies } from "./copies";
import { entryLabel, openEntry } from "./collections";
import { useCollection } from "./series/CollectionStrip";
import { toastError } from "./toast";
import { SwitchSource } from "./SwitchSource";
import { backTo, collectionHref, readHref, replaceHash, seriesHref } from "./route";
import { useSeriesDownloads } from "./useDownloads";
import { OfflineButton, autoRemoveOn, removeOffline, useOfflineChapters } from "./offline";
import { useOffline } from "./connection";
import { forgetForYou } from "./Discover";
import { chapterName, onlyNumber } from "./util";
import { DIMS, loadSettings, saveSettings, SPEEDS, WIDTHS, type ReaderSettings } from "./readerSettings";
import { useAutoScroll } from "./autoScroll";

const chapterText = (c: { chapterNumber: number; name: string }) =>
  c.chapterNumber >= 0 ? `Chapter ${Number.isInteger(c.chapterNumber) ? c.chapterNumber : c.chapterNumber.toFixed(1)}` : c.name;

/** A chapter on the page. Usually one; with continuous reading, the ones you scrolled through and the next. */
interface OpenChapter {
  id: number;
  pages: string[];
}
interface PageSize {
  width: number;
  height: number;
}
const NONE = {};

/**
 * The reader. Webtoons scroll; manga can be read a page at a time (left-to-right or right-to-left),
 * chosen per series. The bars stay hidden while reading; tap the middle of the page to show them.
 */
export function Reader({ mangaId, chapterId, startPage, onMenu }: { mangaId: number; chapterId: number; startPage?: number; onMenu: () => void }) {
  const [chrome, setChrome] = useState(false);
  const [rawData, setData] = useState<SeriesData | null>(null);
  // 18+ series while 18+ mode is off: the server refuses it, and nothing of it is shown here.
  const [locked, setLocked] = useState(false);
  // Same copy choice as the series page; a hidden copy opened directly still reads with the full list.
  const data = useMemo(() => {
    if (!rawData) return null;
    const one = applyCopies(rawData);
    return one.chapters.some((c) => c.id === chapterId) ? one : rawData;
  }, [rawData, chapterId]);
  const [open, setOpen] = useState<OpenChapter[]>([]);
  const pages = open.find((c) => c.id === chapterId)?.pages ?? null;
  // The chapter scrolled into, rather than opened: it's already on the page, so nothing is reset for it.
  const flowedTo = useRef<number | null>(null);
  // The chapter the page has been set up for: just after a move, the old scroll position still applies to the old one.
  const settled = useRef<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // "Try again" on a chapter that didn't open asks for its pages again.
  const [attempt, setAttempt] = useState(0);
  const [current, setCurrent] = useState(0);
  // Pages that failed to load: negative = showing "Try again"; positive = retry attempt number (the server gets
  // fresh image links for a retry). The first retry happens by itself.
  const [failedIn, setFailedIn] = useState<Record<number, Record<number, number>>>({});
  const failed = failedIn[chapterId] ?? (NONE as Record<number, number>);
  // Loaded pages with their sizes, so a page drawn again takes up its room before it arrives.
  const [loadedIn, setLoadedIn] = useState<Record<number, Record<number, PageSize>>>({});
  const loadedPages = loadedIn[chapterId] ?? (NONE as Record<number, PageSize>);
  const [prefs, setPrefs] = useState<ReaderPrefs>({ mode: "scroll", direction: "ltr" });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsDialog = useDialog(() => setSettingsOpen(false));
  const [look, setLook] = useState<ReaderSettings>(loadSettings);
  const [playing, setPlaying] = useAutoScroll(look.speed);
  // Paged mode: one step past the last page shows the end-of-chapter screen.
  const [atEnd, setAtEnd] = useState(false);

  useEffect(() => {
    // The engine's saved copy answers at once (no source site), so your place is known before the pages
    // arrive; the live answer replaces it. Before this, a slow live answer meant the pages loaded first and
    // the chapter opened at the top (Dan, Dec 18).
    let live = false;
    let stale = false;
    const use = (d: SeriesData) => {
      setData(d);
      if (d.reader) setPrefs({ mode: d.reader.mode, direction: d.reader.direction });
    };
    const refused = (e: unknown) => {
      if (!stale && e instanceof Error && e.message === "18+ mode is locked.") setLocked(true);
    };
    seriesSaved(mangaId).then((d) => !stale && !live && use(d), refused);
    series(mangaId).then((d) => {
      if (stale) return;
      live = true;
      use(d);
    }, refused);
    return () => {
      stale = true;
    };
  }, [mangaId]);

  useEffect(() => {
    setError(null);
    if (flowedTo.current === chapterId && pages) {
      settled.current = chapterId;
      return setCurrent(scrollPosition().pageIndex);
    }
    flowedTo.current = null;
    // Opened fresh: until its own pages are in, the ones on the page belong to where you were (this chapter may even be
    // among them, further down), and going by them would move straight back.
    settled.current = null;
    setOpen([]);
    setFailedIn({});
    setLoadedIn({});
    setCurrent(0);
    setAtEnd(false);
    setChrome(false);
    setPlaying(false);
    window.scrollTo(0, 0);
    let stale = false;
    chapterPages(mangaId, chapterId).then(
      (r) => {
        if (stale) return;
        if (r.movedTo) replaceHash(readHref(mangaId, r.movedTo, startPage));
        else {
          settled.current = chapterId;
          setOpen([{ id: chapterId, pages: r.pages }]);
        }
      },
      (e: unknown) => !stale && setError(e instanceof Error ? e.message : "Couldn't load this chapter."),
    );
    return () => {
      stale = true;
    };
  }, [mangaId, chapterId, attempt]);

  const paged = prefs.mode === "paged";
  const rtl = paged && prefs.direction === "rtl";
  const { states, download } = useSeriesDownloads(mangaId);
  const stripRef = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  // Resume position only applies when reopening the chapter you left off in. Worked out while rendering,
  // so the pages up to it load straight away in the same pass.
  const p = data?.progress;
  const resume = useMemo(
    () =>
      // Scrolled into: you're already there.
      flowedTo.current === chapterId ? null
      // A page picked from the series page wins over where you left off.
      : startPage !== undefined
        ? { index: startPage, offset: 0 }
        : p && p.chapterId === chapterId && (p.pageIndex > 0 || p.pageOffset > 0) ? { index: p.pageIndex, offset: p.pageOffset } : null,
    [chapterId, startPage, p?.chapterId, !!data],
  );
  const target = useRef(resume);
  target.current = resume;

  // The place can turn up after the pages have loaded (series answer slower than the pages): go there then.
  useEffect(() => {
    restored.current = !resume;
    if (resume && !paged) {
      const img = stripRef.current?.children[resume.index];
      if (img instanceof HTMLImageElement && img.complete && img.naturalHeight > 0) restoreFor(resume.index, img);
    }
  }, [resume]);

  // Paged mode jumps straight to the saved page.
  useEffect(() => {
    if (!paged || !pages || restored.current || !target.current) return;
    setCurrent(Math.min(target.current.index, pages.length - 1));
    restored.current = true;
  }, [paged, pages, resume]);

  const index = data ? data.chapters.findIndex((c) => c.id === chapterId) : -1;
  const chapter = index >= 0 ? data!.chapters[index] : null;
  const offline = useOffline();
  const savedHere = useOfflineChapters();
  // Offline, previous and next skip to the chapters saved on this device.
  const usable = (c: { id: number }) => !offline || !!savedHere?.some((x) => x.chapterId === c.id);
  const prev = index > 0 ? [...data!.chapters.slice(0, index)].reverse().find(usable) ?? null : null;
  const next = index >= 0 ? data!.chapters.slice(index + 1).find(usable) ?? null : null;
  // Moving between chapters swaps the page, so Back from any chapter returns to the series, not the last chapter.
  // Before leaving a chapter, save where you are (the 2-second save may not have run yet). Going on to the
  // next chapter from the end screen, or with the end in view, marks this one finished.
  const go = (c: { id: number } | null, finished = false) => {
    // Mid-way into the next chapter by scrolling: "next" would still mean that one.
    if (!c || (flowedTo.current !== null && flowedTo.current !== chapterId)) return;
    const done = save.current(false, finished);
    // A finished chapter saved on this device makes room once you've moved on from it.
    const forward = (data?.chapters.findIndex((x) => x.id === c.id) ?? -1) > index;
    if (done && forward && autoRemoveOn() && savedHere?.some((x) => x.chapterId === chapterId)) void removeOffline(chapterId);
    flowedTo.current = null;
    replaceHash(readHref(mangaId, c.id));
  };

  function restoreFor(i: number, img: HTMLImageElement) {
    if (paged) return;
    const t = target.current;
    if (!t || t.index !== i || restored.current) return;
    restored.current = true;
    held.current = { img, offset: t.offset };
    keepPlace();
  }

  // Pages above your place can still be loading, and each one changes height when it arrives. Browsers without scroll
  // anchoring (Safari before iOS 27) then drift to another page, so stay on the place until you scroll yourself.
  const held = useRef<{ img: HTMLImageElement; offset: number } | null>(null);
  function keepPlace() {
    const h = held.current;
    if (!h) return;
    if (!h.img.isConnected) return void (held.current = null);
    const off = h.img.getBoundingClientRect().top + h.img.height * h.offset;
    if (Math.abs(off) >= 1) window.scrollTo(0, window.scrollY + off);
  }
  useEffect(() => {
    if (!pages || paged || !stripRef.current) return;
    const sizes = new ResizeObserver(keepPlace);
    sizes.observe(stripRef.current);
    const letGo = () => (held.current = null);
    const moves = ["wheel", "touchmove", "keydown", "mousedown"] as const;
    moves.forEach((m) => window.addEventListener(m, letGo, { passive: true }));
    return () => {
      held.current = null;
      sizes.disconnect();
      moves.forEach((m) => window.removeEventListener(m, letGo));
    };
  }, [pages, paged, chapterId]);

  // Failed pages are short boxes, so the end of the chapter can come into view long before you've read it. Reaching
  // the end only counts as finishing once the last page has loaded and no page is still missing.
  const complete = !!pages && !!loadedPages[pages.length - 1] && Object.keys(failed).every((i) => loadedPages[Number(i)]);
  const completeRef = useRef(complete);
  completeRef.current = complete;

  // Scroll mode: work out which page is at the top of the screen and how far into it.
  function scrollPosition() {
    const imgs = Array.from(stripRef.current?.querySelectorAll<HTMLElement>("img, .pageError") ?? []);
    let pageIndex = 0;
    let pageOffset = 0;
    imgs.forEach((img, i) => {
      const r = img.getBoundingClientRect();
      if (r.top <= 1 && r.bottom > 1 && r.height > 0) {
        pageIndex = i;
        pageOffset = Math.min(1, Math.max(0, -r.top / r.height));
      }
    });
    const last = imgs.at(-1)?.getBoundingClientRect();
    // The whole chapter is above the screen (its end, or already in the next one).
    if (last && last.height > 0 && last.bottom <= 1) {
      pageIndex = imgs.length - 1;
      pageOffset = 1;
    }
    return { pageIndex, pageOffset, finished: completeRef.current && !!last && last.height > 0 && last.bottom <= window.innerHeight + 80 };
  }

  const save = useRef<(keepalive: boolean, finished?: boolean) => boolean>(() => false);
  /** Chapter ids already saved as finished, so reaching the end saves once, straight away. */
  const finishedSaved = useRef(new Set<number>());
  save.current = (keepalive, finished = false) => {
    if (!pages || !chapter || (!restored.current && !finished)) return false;
    const pos = paged ? { pageIndex: current, pageOffset: 0, finished: complete && (atEnd || current >= pages.length - 1) } : scrollPosition();
    if (finished) pos.finished = true;
    if (pos.finished) finishedSaved.current.add(chapterId);
    saveProgress(mangaId, { chapterId, chapterNumber: chapter.chapterNumber, chapterName: chapter.name, pageCount: pages.length, ...pos }, keepalive).catch(() => {});
    return pos.finished;
  };

  // Continuous reading: the chapter crossing the middle of the screen is the one you're reading. Moving into
  // another one saves this one (finished when going forward, unless some of its pages never loaded) and swaps
  // the address; the pages stay where they are.
  const flow = useRef(() => {});
  flow.current = () => {
    const strip = stripRef.current;
    const at = open.findIndex((c) => c.id === chapterId);
    if (paged || !strip || at < 0 || !restored.current || settled.current !== chapterId) return;
    // The address already points at another chapter: that move finishes first.
    if (window.location.hash.split("?")[0] !== readHref(mangaId, chapterId)) return;
    const middle = window.innerHeight / 2;
    const after = open[at + 1];
    const forward = !!after && strip.parentElement!.nextElementSibling!.getBoundingClientRect().top <= middle;
    const to = forward ? after : strip.parentElement!.getBoundingClientRect().top > middle ? open[at - 1] : undefined;
    if (!to) return;
    const missing = Object.keys(failed).some((i) => !loadedPages[Number(i)]);
    const done = save.current(false, forward && !missing);
    if (done && forward && autoRemoveOn() && savedHere?.some((x) => x.chapterId === chapterId)) void removeOffline(chapterId);
    flowedTo.current = to.id;
    replaceHash(readHref(mangaId, to.id));
  };

  // Scroll mode: update the page counter as you go and save a couple of seconds after scrolling stops.
  useEffect(() => {
    if (!pages || paged) return;
    let timer: number | undefined;
    let frame = 0;
    const saveSoon = () => {
      if (timer === undefined) timer = window.setTimeout(() => { timer = undefined; save.current(false); }, 2000);
    };
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const pos = scrollPosition();
        setCurrent(pos.pageIndex);
        // Reaching the end saves at once, so moving on quickly can't lose it.
        if (pos.finished && restored.current && !finishedSaved.current.has(chapterId)) save.current(false);
        flow.current();
      });
      saveSoon();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    if (flowedTo.current === chapterId) {
      // Scrolled into: your place is now here, even if you stop right away. A long jump can pass more than one chapter.
      saveSoon();
      flow.current();
    }
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [pages, paged, chapterId]);

  // Paged mode: save on every page turn, and when the last missing page arrives.
  useEffect(() => {
    if (paged && pages) save.current(false);
  }, [current, atEnd, paged, pages, complete]);
  // Scroll mode: the last missing page can arrive while the end is already in view, with no scrolling after it.
  useEffect(() => {
    if (complete && !paged && restored.current && !finishedSaved.current.has(chapterId) && scrollPosition().finished) save.current(false);
  }, [complete, paged, chapterId]);

  // Always save when the app is hidden or closed.
  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && save.current(true);
    const onLeave = () => save.current(true);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onLeave);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onLeave);
    };
  }, []);

  // Paged mode page turns. "Forward" means toward the end of the chapter.
  function forward() {
    if (!pages) return;
    if (atEnd) return go(next, true);
    if (current < pages.length - 1) setCurrent(current + 1);
    else setAtEnd(true);
  }
  function back() {
    if (atEnd) return setAtEnd(false);
    if (current > 0) setCurrent(current - 1);
    else go(prev);
  }

  function jumpTo(i: number) {
    setAtEnd(false);
    held.current = null;
    if (paged) return setCurrent(i);
    const el = stripRef.current?.children[i] as HTMLElement | undefined;
    if (el) window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top);
  }

  function onTap(e: MouseEvent) {
    // Links, buttons and the bars do their own thing.
    if ((e.target as HTMLElement).closest("a, button, input, select, aside, .readerBar, .sheet")) return;
    if (paged && !atEnd) {
      // Paged: outer thirds turn pages (mirrored for right-to-left), the middle shows the bars.
      const x = e.clientX / window.innerWidth;
      if (x < 1 / 3) return rtl ? forward() : back();
      if (x > 2 / 3) return rtl ? back() : forward();
    }
    setChrome((v) => !v);
  }

  // Paged: swipe to turn pages.
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: TouchEvent) => (touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY });
  const onTouchEnd = (e: TouchEvent) => {
    if (!paged || !touch.current) return;
    const dx = e.changedTouches[0].clientX - touch.current.x;
    const dy = e.changedTouches[0].clientY - touch.current.y;
    touch.current = null;
    if (Math.abs(dx) < 50 || Math.abs(dy) > Math.abs(dx)) return;
    // Swiping left moves forward in left-to-right books, backward in right-to-left ones.
    if (dx < 0) return rtl ? back() : forward();
    return rtl ? forward() : back();
  };

  // Keyboard: arrows turn pages in paged mode (chapters in scroll mode), Esc back to the series, M for the bars.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || (e.target as HTMLElement).closest("input, textarea, select") || document.querySelector(".sheet")) return;
      const right = e.key === "ArrowRight";
      const left = e.key === "ArrowLeft";
      if (paged && (right || left || e.key === " ")) {
        e.preventDefault();
        if (e.key === " ") return forward();
        return (right !== rtl) ? forward() : back();
      }
      if (right) go(next);
      else if (left) go(prev);
      else if (e.key === "Escape") backTo(seriesHref(mangaId));
      else if (e.key === "m") setChrome((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Tab title shows where you are (left plain for 18+ series, so they stay out of browser history).
  useEffect(() => {
    if (!data || !chapter || data.adult) return;
    document.title = `${chapterText(chapter)} · ${tidyTitle(data.manga.title)}`;
    return () => {
      document.title = "Sapphire";
    };
  }, [data?.manga.title, chapter?.id]);

  // Warm the next chapter's page list, and near the end of this one, its first pages.
  useEffect(() => {
    if (pages && next) chapterPages(mangaId, next.id).catch(() => {});
  }, [pages, next?.id]);
  const warmed = useRef<number | null>(null);
  useEffect(() => {
    if (!pages || !next || warmed.current === next.id || current < pages.length - 4) return;
    warmed.current = next.id;
    chapterPages(mangaId, next.id).then((r) => r.pages.slice(0, 3).forEach((src) => (new Image().src = src)), () => {});
  }, [current, pages, next?.id]);
  // Continuous reading: near the end, the next chapter goes on the page. If it can't be loaded, the end screen stays.
  const last = open.at(-1)?.id === chapterId;
  const asking = useRef<number | null>(null);
  useEffect(() => {
    if (!look.continuous || paged || !pages || !next || !last || current < pages.length - 4 || asking.current === next.id) return;
    asking.current = next.id;
    chapterPages(mangaId, next.id)
      .then(
        (r) => {
          if (r.movedTo || r.pages.length === 0) return;
          setOpen((list) => (list.at(-1)?.id === chapterId && !list.some((c) => c.id === next.id) ? [...list, { id: next.id, pages: r.pages }] : list));
        },
        () => {},
      )
      .finally(() => (asking.current = null));
  }, [look.continuous, paged, pages, next?.id, last, current]);
  // Paged: keep the next two pages ready.
  useEffect(() => {
    if (paged && pages) pages.slice(current + 1, current + 3).forEach((src) => (new Image().src = src));
  }, [paged, pages, current]);

  // Another page width changes every page's height: stay on the same spot.
  const spot = useRef<{ pageIndex: number; pageOffset: number } | null>(null);
  function changeLook(change: Partial<ReaderSettings>) {
    if (change.width !== undefined && pages && !paged && restored.current) spot.current = scrollPosition();
    const v = { ...look, ...change };
    setLook(v);
    saveSettings(v);
    // Switched off: take away the next chapter if it was already added.
    if (change.continuous === false) setOpen((list) => list.slice(0, list.findIndex((c) => c.id === chapterId) + 1));
  }
  useLayoutEffect(() => {
    const at = spot.current;
    spot.current = null;
    const el = at && stripRef.current?.children[at.pageIndex];
    if (!at || !el) return;
    const box = el.getBoundingClientRect();
    window.scrollTo(0, window.scrollY + box.top + box.height * at.pageOffset);
  }, [look.width]);

  function play() {
    setSettingsOpen(false);
    setChrome(false);
    setPlaying(true);
  }

  async function changePrefs(p: ReaderPrefs, scope: PrefsScope = "series") {
    setPrefs(p);
    setAtEnd(false);
    setPlaying(false);
    if (p.mode === "paged") setOpen((list) => list.filter((c) => c.id === chapterId));
    await setReaderPrefs(mangaId, p, scope).catch(() => {});
  }

  const pageSrc = (id: number, src: string, retry: number) => (retry > 0 ? `${src}${src.includes("?") ? "&" : "?"}retry=${retry}&chapter=${id}` : src);
  // Pages tend to fail together (expired links), so one tap retries all of them.
  const retryFailed = (id: number) => setFailedIn((all) => ({ ...all, [id]: Object.fromEntries(Object.entries(all[id] ?? {}).map(([i, n]) => [i, Math.abs(n)])) }));
  const pageImage = (id: number, src: string, i: number, eager: boolean) => {
    const fails = failedIn[id]?.[i];
    const size = loadedIn[id]?.[i];
    return fails !== undefined && fails < 0 ? (
      <div key={src} className="pageError">
        <p>Page {i + 1} didn't load.</p>
        <button type="button" className="button small" onClick={() => retryFailed(id)}>Try again</button>
      </div>
    ) : (
      <img
        key={`${src}#${fails ?? 0}`}
        src={pageSrc(id, src, fails ?? 0)}
        alt={`Page ${i + 1}`}
        className={size ? undefined : "pending"}
        {...(paged ? {} : size)}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        onLoad={(e) => {
          const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
          setLoadedIn((all) => ({ ...all, [id]: { ...all[id], [i]: { width, height } } }));
          if (id === chapterId) restoreFor(i, e.currentTarget);
        }}
        onError={() => setFailedIn((all) => ({ ...all, [id]: { ...all[id], [i]: fails === undefined ? 1 : -(Math.abs(fails) + 1) } }))}
      />
    );
  };
  // A chapter further back than the last one gives way to an empty box of the same height, so a long session doesn't
  // pile up images. Heights go by the page width, so they still hold after turning the phone.
  const boxFor = (c: OpenChapter) => {
    let share = 0;
    let unknown = 0;
    c.pages.forEach((_, i) => {
      const size = loadedIn[c.id]?.[i];
      if (size?.width) share += size.height / size.width;
      else unknown += failedIn[c.id]?.[i] < 0 ? 40 : 70;
    });
    return <div className="strip" key={c.id} style={{ paddingTop: `calc(${share * 100}% + ${unknown}vh)` }} />;
  };
  const activeAt = open.findIndex((c) => c.id === chapterId);
  const nameOf = (id: number) => {
    const c = data?.chapters.find((x) => x.id === id);
    return c ? chapterText(c) : "";
  };

  // A doujin's next part is listed as a series of its own: after the last chapter, the collection says what follows.
  const collection = useCollection(mangaId, !!pages && !!chapter && !next && !offline && data?.adult === true);
  const nextPart = collection && collection.next !== null ? collection.entries[collection.next] : null;
  const upcoming = useRef<{ mangaId: number; chapter: Promise<number> } | null>(null);
  const findPart = (id: number) => {
    if (upcoming.current?.mangaId !== id) {
      const chapter = openEntry(id);
      // A failed look isn't kept, so tapping tries again.
      chapter.catch(() => (upcoming.current = null));
      upcoming.current = { mangaId: id, chapter };
    }
    return upcoming.current!.chapter;
  };
  const nearEnd = !!pages && (atEnd || current >= pages.length - 4);
  useEffect(() => {
    if (nearEnd && nextPart) findPart(nextPart.mangaId).then((c) => chapterPages(nextPart.mangaId, c)).catch(() => {});
  }, [nearEnd, nextPart?.mangaId]);
  const [turning, setTurning] = useState(false);
  async function goPart(id: number) {
    const done = save.current(false, true);
    setTurning(true);
    try {
      const to = await findPart(id);
      if (done && autoRemoveOn() && savedHere?.some((x) => x.chapterId === chapterId)) void removeOffline(chapterId);
      // Takes this one's place, so Back returns to the series page you started from.
      replaceHash(readHref(id, to));
    } catch {
      setTurning(false);
      toastError("Couldn't open the next part. Try again.");
    }
  }

  const endScreen = (
    <div className="readerEnd">
      <p className="muted">{chapter ? `End of ${data?.chapters.length === 1 && data.adult ? tidyTitle(data.manga.title) : chapterText(chapter)}` : ""}</p>
      {next ? (
        <a className="button nextChapter" href={readHref(mangaId, next.id)} onClick={(e) => { e.preventDefault(); go(next, true); }}>Next: {chapterText(next)} →</a>
      ) : (
        <>
          {nextPart ? (
            <div className="nextPart">
              <img src={thumbnailUrl(nextPart.mangaId)} alt="" width={84} height={126} />
              <div>
                <span className="muted small">Next in collection</span>
                <strong>{tidyTitle(nextPart.title)}</strong>
                <span className="muted small">{entryLabel(nextPart)}</span>
              </div>
              <button type="button" className="button" disabled={turning} onClick={(e) => { e.stopPropagation(); void goPart(nextPart.mangaId); }}>
                {turning ? "Opening…" : nextPart.kind === "part" ? `Read part ${nextPart.label} →` : "Read it →"}
              </button>
            </div>
          ) : collection ? (
            <p className="muted">That's the last one in {collection.name}.</p>
          ) : offline ? <p className="muted">That's the last chapter saved on this device. More can be saved next time you're online.</p> : <p className="muted">You're caught up. Sapphire will alert you when a new chapter comes out{data?.inLibrary ? "" : " if you add this series to your library"}.</p>}
          {data && (
            <button
              type="button"
              className={`button secondary likeBtn ${data.liked ? "on" : ""}`}
              aria-pressed={data.liked === true}
              onClick={(e) => {
                e.stopPropagation();
                const on = !data.liked;
                setData((d) => (d ? { ...d, liked: on } : d));
                setLiked(mangaId, on).then(forgetForYou, () => setData((d) => (d ? { ...d, liked: !on } : d)));
              }}
            >
              <span aria-hidden="true">{data.liked ? "♥" : "♡"}</span> {data.liked ? "Liked: you'll see more like this" : "Liked it? Get more like this"}
            </button>
          )}
        </>
      )}
      <div className="endLinks">
        {collection && <a className="linkish" href={collectionHref(collection.id)} onClick={(e) => { e.preventDefault(); backTo(collectionHref(collection.id)); }}>View collection</a>}
        <a className="linkish" href={seriesHref(mangaId)} onClick={(e) => { e.preventDefault(); backTo(seriesHref(mangaId)); }}>{collection ? "Back to the series" : "All chapters"}</a>
      </div>
    </div>
  );

  const total = pages?.length ?? 0;
  const pageLabel = pages ? (atEnd ? "End" : `Page ${Math.min(current + 1, total)} of ${total}`) : "";

  if (locked) {
    return (
      <section className="reader">
        <p className="bad"><strong>18+ mode is locked.</strong></p>
        <p className="muted">Turn it on from the menu to read this.</p>
        <a className="button small" href="#/">Go home</a>
      </section>
    );
  }
  return (
    <section className={`reader ${paged ? "paged" : ""}`} style={{ "--reader-width": `${look.width}px` } as CSSProperties} onClick={onTap} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      {look.dim > 0 && <div className="readerDim" style={{ opacity: look.dim / 100 }} aria-hidden="true" />}
      <header className={`readerBar readerTop ${chrome ? "show" : ""}`}>
        <a className="iconBtn" href={seriesHref(mangaId)} aria-label="Back to the series" onClick={(e) => { e.preventDefault(); backTo(seriesHref(mangaId)); }}>←</a>
        <div className="readerHeading">
          <strong className="readerSeries">{tidyTitle(data?.manga.title ?? "")}</strong>
          <span className="readerSub">
            {chapter ? chapterText(chapter) : ""}
            {chapter && chapter.chapterNumber >= 0 && chapter.name && !onlyNumber(chapter.name) ? ` · ${chapterName(chapter.name, chapter.chapterNumber)}` : ""}
            {pages ? ` · ${pageLabel}` : ""}
          </span>
        </div>
        <div className="readerActions">
          {data && chapter && <DownloadButton state={states[chapter.id]} onDownload={() => download(data.manga, [chapter])} />}
          {chapter && pages && <OfflineButton key={chapter.id} mangaId={mangaId} chapterId={chapter.id} pages={pages} compact />}
          <button type="button" className="iconBtn" aria-label="Reading settings" onClick={() => { setPlaying(false); setSettingsOpen(true); }}>⚙</button>
          <button type="button" className="iconBtn" aria-label="Open menu" onClick={() => { setPlaying(false); onMenu(); }}>
            <span className="burger" aria-hidden="true"><i /><i /><i /></span>
          </button>
        </div>
      </header>

      {error && (
        <div className="readerError" role="alert">
          <p className="bad">{error}</p>
          <div className="readerErrorActions">
            <button type="button" className="button" onClick={(e) => { e.stopPropagation(); setAttempt((n) => n + 1); }}>Try again</button>
            {!offline && !locked && <SwitchSource mangaId={mangaId} chapterNumber={chapter && chapter.chapterNumber >= 0 ? chapter.chapterNumber : undefined} />}
            <a className="button secondary" href={seriesHref(mangaId)} onClick={(e) => { e.preventDefault(); backTo(seriesHref(mangaId)); }}>Back to the series</a>
          </div>
        </div>
      )}
      {!pages && !error && (
        <div className="readerLoading">
          <Loading label="Loading pages from the source…" size="lg" />
        </div>
      )}

      {pages && !paged && (
        <>
          {open.map((c, n) => (
            <div key={c.id} className="openChapter">
              {n > 0 && (
                <div className="chapterBreak">
                  <span className="muted small">End of {nameOf(open[n - 1].id)}</span>
                  <strong>{nameOf(c.id)}</strong>
                </div>
              )}
              {Math.abs(n - activeAt) > 1 ? boxFor(c) : (
                <div className="strip" ref={c.id === chapterId ? stripRef : undefined}>
                  {c.pages.map((src, i) => pageImage(c.id, src, i, c.id === chapterId && (i < 3 || i <= (target.current?.index ?? 0))))}
                </div>
              )}
            </div>
          ))}
          {/* Room under a short next chapter, so it can still reach the middle of the screen. */}
          {last ? endScreen : <div className="moreToCome" />}
        </>
      )}
      {pages && paged && (
        <div className={`pageView ${rtl ? "rtl" : ""}`} aria-live="polite">
          {atEnd ? endScreen : pageImage(chapterId, pages[current], current, true)}
        </div>
      )}

      <footer className={`readerBar readerBottom ${chrome ? "show" : ""}`}>
        {pages && total > 1 && (
          <label className="pageSlider">
            <span>{atEnd ? total : Math.min(current + 1, total)}</span>
            <input
              type="range"
              min={1}
              max={total}
              value={Math.min(current + 1, total)}
              dir={rtl ? "rtl" : "ltr"}
              onChange={(e) => jumpTo(Number(e.target.value) - 1)}
              aria-label="Go to page"
            />
            <span>{total}</span>
          </label>
        )}
        {(data?.chapters.length ?? 2) > 1 && (
        <div className="readerBarRow">
          <button type="button" className="iconBtn" disabled={!prev} onClick={() => go(prev)} aria-label="Previous chapter">⏮</button>
          {data && (
            <select className="chapterPick" value={chapterId} onChange={(e) => go({ id: Number(e.target.value) })} aria-label="Go to chapter">
              {[...data.chapters].reverse().map((c) => (
                <option key={c.id} value={c.id}>
                  {chapterText(c)}{data.readChapterIds.includes(c.id) ? " ✓" : ""}
                </option>
              ))}
            </select>
          )}
          <button type="button" className="iconBtn" disabled={!next} onClick={() => go(next)} aria-label="Next chapter">⏭</button>
          {!paged && pages && (
            <button type="button" className="iconBtn" onClick={() => (playing ? setPlaying(false) : play())} aria-label={playing ? "Pause auto-scroll" : "Start auto-scroll"}>
              <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true">{playing ? <path d="M4 3h3v10H4zM9 3h3v10H9z" /> : <path d="M4 2.5v11l9.5-5.5z" />}</svg>
            </button>
          )}
        </div>
        )}
      </footer>

      {settingsOpen && (
        <div className="sheetBackdrop" onClick={() => setSettingsOpen(false)}>
          <div ref={settingsDialog} className="sheet" role="dialog" aria-modal="true" aria-label="Reading settings" onClick={(e) => e.stopPropagation()}>
            <div className="sheetHandle" aria-hidden="true" />
            <h3>Reading mode</h3>
            <div className="segmented" role="radiogroup" aria-label="Reading mode">
              {([
                ["scroll", "ltr", "Scroll", "Webtoons and manhwa"],
                ["paged", "ltr", "Pages →", "Left to right"],
                ["paged", "rtl", "← Pages", "Right to left (manga)"],
              ] as const).map(([mode, direction, label, hint]) => {
                const on = prefs.mode === mode && (mode === "scroll" || prefs.direction === direction);
                return (
                  <button key={label} type="button" role="radio" aria-checked={on} className={on ? "on" : ""} onClick={() => changePrefs({ mode, direction })}>
                    <strong>{label}</strong>
                    <span>{hint}</span>
                  </button>
                );
              })}
            </div>
            <p className="muted small">
              {paged ? "Tap the left or right side, swipe, or use the arrow keys to turn pages. Tap the middle for the bars." : "Scroll to read. Tap anywhere for the bars."}
              {" "}Saved for this series on this device; your other devices keep their own.
            </p>
            <div className="sheetActions">
              {data?.manga.sourceName && (
                <button type="button" className="button secondary" onClick={() => { void changePrefs(prefs, "source"); setSettingsOpen(false); }}>
                  Use for all {data.manga.sourceName}
                </button>
              )}
              <button type="button" className="button secondary" onClick={() => { void changePrefs(prefs, "all"); setSettingsOpen(false); }}>
                Use for all series
              </button>
            </div>
            <h3>On this device</h3>
            <div className="readerLook">
              {!paged && (
                <label className="lookCheck">
                  <input type="checkbox" checked={look.continuous} onChange={(e) => changeLook({ continuous: e.target.checked })} />
                  <span>
                    Continue into the next chapter
                    <span className="muted small">Keep scrolling at the end instead of tapping Next.</span>
                  </span>
                </label>
              )}
              {!paged && (
                <LookSlider className="lookWidth" label="Page width" value={look.width} range={WIDTHS} text={`${look.width} px`} onChange={(width) => changeLook({ width })} />
              )}
              <LookSlider label="Brightness" value={100 - look.dim} range={{ min: 100 - DIMS.max, max: 100, step: DIMS.step }} text={`${100 - look.dim}%`} onChange={(v) => changeLook({ dim: 100 - v })} />
              {!paged && <LookSlider label="Auto-scroll speed" value={look.speed} range={SPEEDS} text={`${look.speed} of ${SPEEDS.max}`} onChange={(speed) => changeLook({ speed })} />}
              {!paged && pages && (
                <div className="lookPlay">
                  <button type="button" className="button small secondary" onClick={play}>Start auto-scroll</button>
                  <span className="muted small">Tap or scroll to pause.</span>
                </div>
              )}
            </div>
            <div className="sheetActions">
              <button type="button" className="button" onClick={() => setSettingsOpen(false)}>Done</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** One slider in the reading settings, with its value beside the name. */
function LookSlider({ label, value, range, text, onChange, className = "" }: { label: string; value: number; range: { min: number; max: number; step: number }; text: string; onChange: (v: number) => void; className?: string }) {
  return (
    <label className={`lookSlider ${className}`}>
      <span>{label}</span>
      <span className="muted small">{text}</span>
      <input type="range" {...range} value={value} aria-valuetext={text} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}
