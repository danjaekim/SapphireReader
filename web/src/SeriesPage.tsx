import { useEffect, useMemo, useRef, useState } from "react";
import { forgetForYou } from "./Discover";
import { CompareSheet, type CompareSide } from "./Merges";
import { TrackerLinkCard } from "./Trackers";
import { addToLibrary, type Alternative, alternatives, autoMangaBaka, type BakaInfo, categories as loadCategories, type Category, type ChapterInfo, coversChanged, favoriteTags, mangaBaka, markChapters, type MergedName, mergeTitle, removeFromLibrary, type SameSeries, series, type SeriesData, type SeriesGroup, seriesSaved, setAdultMark, setCopyPref, setDisplay, setFavoriteTags, setLiked, setMangaBaka, setPrimaryTags, setSeriesCategories, similar, startCollection, type SimilarResult, thumbnailUrl, unmergeTitle } from "./api";
import { readHere, useOffline } from "./connection";
import { applyCopies, copyGroups, defaultCopy } from "./copies";
import { canonKey } from "./genres";
import { numberOf, OfflineHome, saveManyOffline, useOfflineChapters } from "./offline";
import { collectionHref, goBack, navigate, readHref } from "./route";
import { AlsoOn } from "./series/AlsoOn";
import { BakaSheet } from "./series/BakaSheet";
import { ChapterList, type MarkOffer, type PhoneSaving } from "./series/ChapterList";
import { ManageSheet } from "./series/ManageSheet";
import { MergeSheet } from "./series/MergeSheet";
import { OneChapter } from "./series/OneChapter";
import { LoadError, PinBar, SideFacts } from "./series/PageParts";
import { SameSeriesCard, SimilarSection } from "./series/Similar";
import { Tags } from "./series/Tags";
import { AltTitles, chapterLabel, SeriesSkeleton } from "./series/parts";
import { CollectionStrip, useCollection } from "./series/CollectionStrip";
import { DisplaySheet } from "./series/versions";
import { resetHiddenCache, useRating } from "./shared";
import { tidyTitle } from "./titles";
import { toast, toastError } from "./toast";
import { useDialog } from "./useDialog";
import { useSeriesDownloads } from "./useDownloads";
import { clearPagedCache } from "./usePaged";
import { statusLabel } from "./util";
import { useWindowedRows } from "./windowing";

/** Long tag lists (some sites give 40+) show this many until you ask for the rest. */
const TAG_CAP = 12;

/** The last live answer per series this tab has seen, so going back to a series shows it at once. */
const seenSeries = new Map<number, SeriesData>();

export function SeriesPage({ mangaId, adultUnlocked = false }: { mangaId: number; adultUnlocked?: boolean }) {
  const [rawData, setData] = useState<SeriesData | null>(null);
  // Offline (NAS out of reach): the same page from the copy saved with each chapter, listing only the
  // chapters on this device, with what was read here added in. Online-only parts are left out below.
  const offline = useOffline();
  const deviceSaved = useOfflineChapters();
  // One copy per chapter number when the source lists some twice (official and fan translation).
  const data = useMemo<SeriesData | null>(() => {
    if (!rawData) return rawData;
    if (!offline) return applyCopies(rawData);
    // Wait for the on-device list, so the page doesn't draw once without it and then again.
    if (deviceSaved === null) return null;
    const saved = (deviceSaved ?? []).filter((c) => c.mangaId === mangaId);
    const ids = new Set(saved.map((c) => c.chapterId));
    const known = rawData.chapters.filter((c) => ids.has(c.id));
    // A chapter saved before the copy we have (or under another listing's snapshot) still shows.
    const extra = saved
      .filter((c) => !known.some((k) => k.id === c.chapterId))
      .map((c) => ({ id: c.chapterId, name: c.chapter, chapterNumber: numberOf(c), uploadDate: null, scanlator: null }));
    const chapters = [...known, ...extra].sort((a, b) => a.chapterNumber - b.chapterNumber);
    return applyCopies({ ...rawData, chapters, readChapterIds: [...new Set([...rawData.readChapterIds, ...readHere()])] });
  }, [offline, rawData, deviceSaved, mangaId]);
  const [error, setError] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [newestFirst, setNewestFirst] = useState(true);
  const [fullDesc, setFullDesc] = useState(false);
  // "Show more" only when the description is really cut off at this width.
  const descRef = useRef<HTMLParagraphElement | null>(null);
  const [descCut, setDescCut] = useState(false);
  useEffect(() => {
    const el = descRef.current;
    if (!el || fullDesc) return;
    const measure = () => setDescCut(el.scrollHeight > el.clientHeight + 2);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  });
  const [allTags, setAllTags] = useState(false);
  // Favorite tags (the regular or 18+ list, whichever this series belongs to); star mode lets you pick them here.
  const [favs, setFavs] = useState<string[] | null>(null);
  const [starring, setStarring] = useState(false);
  const favAdult = data?.adult === true;
  useEffect(() => {
    if (!data) return;
    let live = true;
    favoriteTags(favAdult).then((r) => live && setFavs(r.tags), () => live && setFavs(null));
    return () => {
      live = false;
    };
  }, [data !== null, favAdult]);
  const favKeys = new Set((favs ?? []).map(canonKey));
  // Primary tags: picked here (◇ Primary), shown first with an accent ring, matched first by Similar.
  const [primarying, setPrimarying] = useState(false);
  const primaryTags = data?.primaryTags ?? [];
  const primaryKeys = new Set(primaryTags.map((t) => t.toLowerCase()));
  const isPrimary = (t: string) => primaryKeys.has(t.toLowerCase());
  function togglePrimary(tag: string) {
    if (!data) return;
    const before = primaryTags;
    const next = isPrimary(tag) ? before.filter((t) => t.toLowerCase() !== tag.toLowerCase()) : [...before, tag];
    if (next.length > 8) {
      toastError("Pick at most 8 primary tags.");
      return;
    }
    setData((d) => (d ? { ...d, primaryTags: next } : d));
    setPrimaryTags(mangaId, next).then(
      (r) => {
        setData((d) => (d ? { ...d, primaryTags: r.tags } : d));
        setSubsetTry(null);
        setSimilarRun((n) => n + 1);
      },
      () => {
        setData((d) => (d ? { ...d, primaryTags: before } : d));
        toastError("Couldn't save that. Try again.");
      },
    );
  }
  function toggleFav(tag: string) {
    if (!favs) return;
    const before = favs;
    const next = favKeys.has(canonKey(tag)) ? favs.filter((f) => canonKey(f) !== canonKey(tag)) : [...favs, tag];
    setFavs(next);
    setFavoriteTags(next, favAdult).then(
      (r) => {
        setFavs(r.tags);
        forgetForYou();
      },
      () => setFavs(before),
    );
  }
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [jump, setJump] = useState("");
  // Wait for the series (and its other names) before asking, so the lookup can use them.
  const rating = useRating(data?.manga.title ?? null, data !== null, data ? (data.about?.altTitles ?? []) : undefined);
  const score = rating?.score ?? null;
  const banner = rating?.banner ?? null;
  const [fullAlt, setFullAlt] = useState(false);
  // On wide screens the chapter list is as tall as the left column (at least ~one screen's worth of rows), then scrolls.
  const leftRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [listMax, setListMax] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  useEffect(() => {
    setSelected(new Set());
    setAnchor(null);
  }, [mangaId]);
  const loadedOnce = data !== null;
  useEffect(() => {
    const left = leftRef.current;
    const list = listRef.current;
    if (!left || !list) return;
    const wide = window.matchMedia("(min-width: 901px)");
    const measure = () => {
      if (!wide.matches) return setListMax(null);
      const top = list.getBoundingClientRect().top - left.getBoundingClientRect().top;
      setListMax(Math.max(Math.round(left.offsetHeight - top), Math.round(window.innerHeight * 0.6), 420));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(left);
    wide.addEventListener("change", measure);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      wide.removeEventListener("change", measure);
      window.removeEventListener("resize", measure);
    };
  }, [loadedOnce, mangaId, fullDesc, fullAlt]);
  // Esc clears the selection.
  useEffect(() => {
    if (selected.size === 0) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && (setSelected(new Set()), setAnchor(null));
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected.size]);
  // After marking one chapter read, offer to mark the unread ones before it too (handy when you read them elsewhere).
  const [shelves, setShelves] = useState<Category[]>([]);
  useEffect(() => {
    loadCategories().then((r) => setShelves(r.categories), () => {});
  }, []);
  const [offer, setOffer] = useState<MarkOffer | null>(null);

  const { states, download, cancel } = useSeriesDownloads(mangaId);
  const [similarGroups, setSimilarGroups] = useState<SeriesGroup[] | null>(null);
  const [basedOn, setBasedOn] = useState<string[]>([]);
  // Listings Similar found that look like this same series: offered as a merge instead of a recommendation.
  const [sameSeries, setSameSeries] = useState<SameSeries[]>([]);
  const [comparing, setComparing] = useState<[CompareSide, CompareSide] | null>(null);
  // A running "save to phone".
  const [phoneSaving, setPhoneSaving] = useState<PhoneSaving | null>(null);
  async function saveToPhone(ids: number[]) {
    if (ids.length === 0 || phoneSaving) return;
    const start = { done: 0, total: null, lastAt: new Date().toISOString() };
    setPhoneSaving({ done: 0, total: ids.length, page: start });
    try {
      await saveManyOffline(
        mangaId,
        ids,
        (done) => setPhoneSaving({ done, total: ids.length, page: { ...start, lastAt: new Date().toISOString() } }),
        (page) => setPhoneSaving((s) => (s ? { ...s, page } : s)),
      );
      toast(`Saved ${ids.length} chapter${ids.length === 1 ? "" : "s"} on this device for offline reading.`);
    } catch {
      toastError("Saving to this device stopped. The chapters saved so far are kept; try again for the rest.");
    } finally {
      setPhoneSaving(null);
    }
  }
  const [others, setOthers] = useState<Alternative[] | null>(null);

  // Similar series load on their own once the series itself is up, so the page isn't held back.
  const loaded = data !== null;
  // Primary-tag details and parody/group/character rows from the last Similar answer; `subsetTry` is a
  // smaller set of primary tags you're trying out (not saved); `similarRun` asks again after a change.
  const [primaryInfo, setPrimaryInfo] = useState<SimilarResult["primary"]>(undefined);
  const [facetRows, setFacetRows] = useState<NonNullable<SimilarResult["facetRows"]>>([]);
  const [subsetTry, setSubsetTry] = useState<string[] | null>(null);
  const [similarRun, setSimilarRun] = useState(0);
  useEffect(() => setSubsetTry(null), [mangaId]);
  useEffect(() => {
    setSimilarGroups(offline ? [] : null);
    setSameSeries([]);
    if (!loaded || offline) return;
    let cancelled = false;
    similar(mangaId, subsetTry ?? undefined).then(
      (r) => {
        if (cancelled) return;
        setSimilarGroups(r.groups);
        setBasedOn(r.basedOn ?? []);
        setSameSeries(r.sameSeries ?? []);
        setPrimaryInfo(r.primary);
        setFacetRows(r.facetRows ?? []);
      },
      () => !cancelled && setSimilarGroups([]),
    );
    return () => {
      cancelled = true;
    };
  }, [mangaId, loaded, subsetTry, similarRun, offline]);

  const inCollection = useCollection(mangaId, loaded && !offline && adultUnlocked && data?.adult === true);

  // Bumped after a merge, so "Also on" looks again under every merged name.
  const [altRun, setAltRun] = useState(0);
  useEffect(() => {
    setOthers(null);
    if (offline) return setOthers([]);
    alternatives(mangaId).then((r) => setOthers(r.alternatives), () => setOthers([]));
  }, [mangaId, altRun, offline]);

  // Progressive load: the last answer this tab saw (instant when coming back from the reader), then the copy
  // the engine saved (fast), then the live answer from the source site, which replaces whatever is showing.
  const [refreshing, setRefreshing] = useState(false);
  const [staleNote, setStaleNote] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let gotLive = false;
    const seen = seenSeries.get(mangaId) ?? null;
    let showing = seen !== null;
    setData(seen);
    setError(null);
    setErrorDetail(null);
    setStaleNote(null);
    setRefreshing(true);
    if (!seen) {
      seriesSaved(mangaId).then(
        (d) => {
          if (!live || gotLive) return;
          setData(d);
          showing = true;
        },
        () => undefined,
      );
    }
    series(mangaId).then(
      (d) => {
        gotLive = true;
        if (!live) return;
        setData(d);
        setRefreshing(false);
        // 18+ series aren't kept, so nothing of theirs lingers after locking.
        if (!d.adult) seenSeries.set(mangaId, d);
      },
      (e: unknown) => {
        gotLive = true;
        if (!live) return;
        setRefreshing(false);
        const detail = (e as { detail?: string } | null)?.detail ?? null;
        if (showing) {
          setStaleNote(`Couldn't reach the source just now, so this is the list saved last time.${detail ? ` The source said: ${detail}` : ""}`);
          return;
        }
        setError(e instanceof Error ? e.message : "Couldn't load this series.");
        setErrorDetail(detail);
      },
    );
    return () => {
      live = false;
    };
  }, [mangaId, attempt, offline]);

  // Tab title (left plain for 18+ series, so they stay out of browser history).
  useEffect(() => {
    if (!data || data.adult) return;
    document.title = `${tidyTitle(data.manga.title)} · Sapphire`;
    return () => {
      document.title = "Sapphire";
    };
  }, [data?.manga.title]);

  async function mark(chapterIds: number[], read: boolean) {
    if (!data) return;
    const before = rawData;
    const ids = new Set(data.readChapterIds);
    for (const id of chapterIds) (read ? ids.add(id) : ids.delete(id));
    setData((d) => (d ? { ...d, readChapterIds: [...ids] } : d));
    try {
      const r = await markChapters(mangaId, chapterIds, read);
      setData((d) => (d ? { ...d, readChapterIds: r.readChapterIds, progress: r.progress } : d));
      // One chapter's tick says it all; several at once get a word.
      if (chapterIds.length > 1) toast(`Marked ${chapterIds.length} chapters ${read ? "read" : "unread"}.`);
    } catch {
      setData(before);
      toastError(`Couldn't mark ${chapterIds.length === 1 ? "that chapter" : "those chapters"}. Try again.`);
    }
  }

  /** Your own call on 18+: true, false (not 18+), or null (go by the source again). */
  async function changeAdultMark(mark: boolean | null) {
    if (!data) return;
    try {
      await setAdultMark(mangaId, mark);
      setData((d) => (d ? { ...d, markedAdult: mark === true, markedSafe: mark === false, adult: mark ?? d.adultSource === true } : d));
      // Lists and cards decide what to hide from what the server knows, so ask again.
      resetHiddenCache();
      clearPagedCache();
      forgetForYou();
      toast(
        mark === true
          ? "Marked 18+. It's hidden while 18+ mode is locked."
          : mark === false
            ? "Marked not 18+. It shows with your regular series."
            : "Back to following its source on 18+.",
      );
    } catch {
      toastError(mark === true ? "Couldn't mark it. Try again." : "Unlock 18+ mode to change this.");
    }
  }

  const [merging, setMerging] = useState(false);
  // MangaBaka's detailed tags, loaded after the page so it never waits on them.
  const [baka, setBaka] = useState<BakaInfo | null>(null);
  const [bakaPicking, setBakaPicking] = useState(false);
  // One sheet for the less-used controls (18+, version, merges, MangaBaka match), so the page stays readable.
  const [managing, setManaging] = useState(false);
  const manageDialog = useDialog(() => setManaging(false));
  // "Keep it here" on the MangaBaka 18+ question; remembered on this device when 18+ mode is locked (marking needs it unlocked).
  const [bakaAdultKept, setBakaAdultKept] = useState(false);
  useEffect(() => {
    try {
      setBakaAdultKept(localStorage.getItem(`bakaAdultKept.${mangaId}`) === "1");
    } catch {
      setBakaAdultKept(false);
    }
  }, [mangaId]);
  const keepNotAdult = async () => {
    try {
      await setAdultMark(mangaId, false);
      setData((d) => (d ? { ...d, markedSafe: true, markedAdult: false, adult: false } : d));
      toast("Kept with your regular series.");
    } catch {
      try {
        localStorage.setItem(`bakaAdultKept.${mangaId}`, "1");
      } catch {
        // Private mode: it just asks again next time.
      }
      setBakaAdultKept(true);
      toast("Okay, I won't ask again on this device.");
    }
  };
  const [editing, setEditing] = useState(false);
  async function changeMerge(run: () => Promise<{ mergedWith: MergedName[]; title?: string; description?: string | null; about?: SeriesData["about"]; genre?: string[] }>, done?: string) {
    try {
      const r = await run();
      // The series is shown as its primary listing: take its name (and reload covers, which may have swapped).
      const main = r.title ?? r.mergedWith.find((m) => m.primary)?.title ?? data?.sourceTitle ?? data?.manga.title;
      coversChanged();
      setData((d) =>
        d
          ? {
              ...d,
              mergedWith: r.mergedWith,
              manga: { ...d.manga, title: main ?? d.manga.title, ...(r.description !== undefined ? { description: r.description ?? "" } : {}), ...(r.genre ? { genre: r.genre } : {}) },
              ...(r.about ? { about: r.about } : {}),
            }
          : d,
      );
      clearPagedCache();
      setAltRun((n) => n + 1);
      if (r.genre && r.genre.join("|") !== data?.manga.genre.join("|")) setSimilarRun((n) => n + 1); // Similar goes by the tags.
      if (done) toast(done);
    } catch (err) {
      // Say what went wrong (the server's reason, or a failure in updating the page), not just "try again".
      toastError(err instanceof Error && err.message ? `Couldn't change that: ${err.message}` : "Couldn't change that. Try again.");
    }
  }

  /** After a version label or preference changes: take the new labels, and look at other sources again. */
  async function versionsChanged() {
    const d = await series(mangaId).catch(() => null);
    if (d) setData((x) => (x ? { ...x, mergedWith: d.mergedWith, version: d.version, preferredVersion: d.preferredVersion } : x));
    setAltRun((n) => n + 1);
  }

  async function toggleLike() {
    if (!data) return;
    const next = !data.liked;
    setData((d) => (d ? { ...d, liked: next } : d));
    try {
      await setLiked(mangaId, next);
      forgetForYou();
    } catch {
      setData((d) => (d ? { ...d, liked: !next } : d));
    }
  }

  async function toggleLibrary() {
    if (!data) return;
    const next = !data.inLibrary;
    setData((d) => (d ? { ...d, inLibrary: next } : d));
    try {
      if (next) await addToLibrary(mangaId, data.manga.sourceId, data.manga.sourceName, data.manga.title);
      else await removeFromLibrary(mangaId);
    } catch {
      setData((d) => (d ? { ...d, inLibrary: !next } : d));
      toastError(next ? "Couldn't add it to your library. Try again." : "Couldn't remove it from your library. Try again.");
    }
  }

  const readIds = new Set(data?.readChapterIds ?? []);
  // Copies of the same chapter (official and not): which groups there are and which one is showing.
  const copyChoices = rawData ? copyGroups(rawData.chapters) : [];
  const copyShown = rawData ? (rawData.copyPref ?? defaultCopy(rawData.chapters)) : null;
  async function pickCopy(key: string) {
    if (!rawData) return;
    const before = rawData.copyPref ?? null;
    setData({ ...rawData, copyPref: key });
    try {
      await setCopyPref(mangaId, key);
    } catch {
      setData((d) => (d ? { ...d, copyPref: before } : d));
      toastError("Couldn't save that choice. Try again.");
    }
  }
  const rawAbout = data?.about ?? { body: data?.manga.description ?? "", altTitles: [], stats: [] };
  // Some sites write their descriptions in Markdown; show **bold** and __bold__ as plain text.
  const about = { ...rawAbout, body: rawAbout.body.replace(/(\*\*|__)(.+?)\1/g, "$2") };
  // A tidied title keeps the full one (with its circle, artist and tags) at the front of the other names.
  const fullTitles = data && tidyTitle(data.manga.title) !== data.manga.title ? [data.manga.title, ...about.altTitles] : about.altTitles;
  // Same rule as the library: everything up to the furthest chapter you've finished (or are on) is behind you,
  // marked or not. "Unread" is what comes after it.
  const place = data?.progress;
  const doneThrough = data
    ? Math.max(
        place ? (readIds.has(place.chapterId) ? place.chapterNumber : place.chapterNumber - 1e-6) : -Infinity,
        ...data.chapters.filter((c) => readIds.has(c.id)).map((c) => c.chapterNumber),
      )
    : -Infinity;
  const unmarked = data ? data.chapters.filter((c) => !readIds.has(c.id)) : [];
  const unread = offline ? unmarked : unmarked.filter((c) => doneThrough < 0 || c.chapterNumber > doneThrough);
  const skipped = unmarked.length - unread.length;
  const toDownload = unread.filter((c) => !states[c.id] || states[c.id].status === "failed");
  const [cancelling, setCancelling] = useState(false);
  async function cancelDownloads() {
    setCancelling(true);
    try {
      const n = await cancel();
      toast(`Cancelled ${n} download${n === 1 ? "" : "s"}.`);
    } catch {
      toastError("Couldn't cancel the downloads. Try again.");
    } finally {
      setCancelling(false);
    }
  }
  const onDevice = new Set((deviceSaved ?? []).map((c) => c.chapterId));
  // The next unread chapters from your place on, not yet on this device.
  const nextForPhone = data
    ? data.chapters.filter((c) => !readIds.has(c.id) && !onDevice.has(c.id) && (!data.progress || c.chapterNumber >= data.progress.chapterNumber)).slice(0, 5)
    : [];
  const phoneLabel = phoneSaving ? `Saving ${phoneSaving.done} of ${phoneSaving.total}…` : null;
  const working = Object.values(states).filter((d) => d.status === "queued" || d.status === "downloading").length;
  // The chapter downloading to the NAS right now, for its progress bar.
  const currentState = Object.values(states).find((d) => d.status === "downloading");
  const current = currentState && data ? { state: currentState, chapter: data.chapters.find((c) => c.id === currentState.chapterId) } : null;
  const resume = data?.progress ? data.chapters.find((c) => c.id === data.progress!.chapterId) : undefined;
  // Finished the chapter you were on: point at the next one, or say you're caught up.
  const resumeDone = !!resume && readIds.has(resume.id);
  // (The next one you haven't read: chapters after your place may already be read, say on another source.)
  // Offline the list is just what's on this device, so "next" is the first of those not read yet.
  const next = offline
    ? data?.chapters.find((c) => !readIds.has(c.id))
    : resume && resumeDone ? data!.chapters.slice(data!.chapters.indexOf(resume) + 1).find((c) => !readIds.has(c.id)) : undefined;
  // With a single chapter, the page you're on says more than the chapter does.
  const onPage = place && resume && !resumeDone && (offline ? rawData : data)?.chapters.length === 1 ? place.pageIndex + 1 : null;
  const caughtUp = offline ? !!data && data.chapters.length > 0 && !next : resumeDone && !next;

  const hasBakaData = !!data;
  useEffect(() => {
    setBaka(null);
    if (!hasBakaData) return;
    let live = true;
    mangaBaka(mangaId).then((b) => live && setBaka(b)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [mangaId, hasBakaData]);
  const changeBaka = async (run: () => Promise<BakaInfo>, done: string) => {
    try {
      setBaka(await run());
      toast(done);
    } catch (err) {
      toastError(err instanceof Error ? err.message : "Couldn't change that.");
    }
  };

  // Phones: once the title and Read button scroll out of view, a bar pinned to the top keeps them in reach.
  const actionsRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);
  const hasData = !!data;
  useEffect(() => {
    const el = actionsRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setPinned(!e.isIntersecting && e.boundingClientRect.top < 0), { threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, [hasData]);

  // The chapters as listed (order and "Find chapter" filter applied).
  const listed = data
    ? (newestFirst ? [...data.chapters].reverse() : data.chapters).filter(
        (c) => !jump.trim() || chapterLabel(c).toLowerCase().includes(jump.trim().toLowerCase()) || c.name.toLowerCase().includes(jump.trim().toLowerCase()),
      )
    : [];
  // Only the rows near the screen are drawn (a 1,200-chapter series would otherwise put 11,000 elements on the page).
  const rows = useWindowedRows(listRef, listed.length, `${mangaId}|${newestFirst}|${jump}|${offline}`);
  const picked = data ? data.chapters.filter((c) => selected.has(c.id)) : [];
  const allPicked = listed.length > 0 && listed.every((c) => selected.has(c.id));

  /** Click toggles one chapter; shift-click selects everything between the last one you clicked and this one. */
  function pick(c: ChapterInfo, range: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      const from = anchor === null ? -1 : listed.findIndex((x) => x.id === anchor);
      const to = listed.findIndex((x) => x.id === c.id);
      if (range && from >= 0 && to >= 0) {
        for (let i = Math.min(from, to); i <= Math.max(from, to); i++) next.add(listed[i].id);
      } else if (next.has(c.id)) next.delete(c.id);
      else next.add(c.id);
      return next;
    });
    setAnchor(c.id);
  }
  const clearPicks = () => {
    setSelected(new Set());
    setAnchor(null);
  };
  const isRating = (label: string) => /rating|score/i.test(label);
  // The description can name details the source's own fields leave out (tags, author, artist, status, year).
  const info = about.info ?? {};
  const allGenres = data ? [...data.manga.genre, ...(about.tags ?? []).filter((t) => !data.manga.genre.some((g) => canonKey(g) === canonKey(t)))] : [];
  // Primary tags come first.
  const genres = [...allGenres.filter((g) => isPrimary(g)), ...allGenres.filter((g) => !isPrimary(g))];
  // MangaBaka tags the source's own list doesn't have: core and defining ones up front, the rest on request.
  const bakaExtra = baka?.match ? baka.match.tags.filter((t) => !genres.some((g) => canonKey(g) === canonKey(t.name))) : [];
  const bakaMain = [...bakaExtra.filter((t) => isPrimary(t.name)), ...bakaExtra.filter((t) => !isPrimary(t.name) && (t.weight === "core" || t.weight === "defining"))];
  // One tag row: the source's tags, then MangaBaka's central ones (outlined), capped until "+N more"
  // opens everything, MangaBaka's minor tags included.
  const tagsShown = allTags
    ? { source: genres, baka: [...bakaExtra.filter((t) => isPrimary(t.name)), ...bakaExtra.filter((t) => !isPrimary(t.name))] }
    : { source: genres.slice(0, TAG_CAP), baka: bakaMain.slice(0, Math.max(0, TAG_CAP - Math.min(genres.length, TAG_CAP)) + 4) };
  const tagsHidden = allTags ? 0 : genres.length + bakaExtra.length - tagsShown.source.length - tagsShown.baka.length;
  const status = data && statusLabel(data.manga.status) !== "Unknown" ? statusLabel(data.manga.status) : info.status ?? "Unknown";
  const author = data?.manga.author || info.author;
  const artist = data?.manga.artist || info.artist;
  const rank = about.stats.find((st) => /^rank$/i.test(st.label));
  // Ratings from every place that has one, shown together under the title.
  const ratings: { label: string; value: string; title: string }[] = [
    ...(score != null ? [{ label: "AniList", value: (score / 10).toFixed(1), title: "AniList average score, out of 10" }] : []),
    ...about.stats.filter((st) => isRating(st.label)).map((st) => ({ label: data?.manga.sourceName ?? "Site", value: st.value, title: `${st.label} on ${data?.manga.sourceName ?? "the source"}` })),
    ...(rating?.mu != null ? [{ label: "MangaUpdates", value: rating.mu.toFixed(1), title: "MangaUpdates rating, out of 10" }] : []),
  ];
  // A one-chapter series (not one with a single chapter saved on this device while offline).
  const single = rawData?.chapters.length === 1;
  // Plain numbers for the box on the left: chapters plus whatever else the site counts (bookmarks, views…).
  const counts = [
    single
      ? { label: "Pages", value: pageCount === null ? "…" : pageCount < 0 ? "—" : String(pageCount) }
      : { label: "Chapters", value: String(data ? (data.latest.latestNumber !== null ? Math.floor(data.latest.latestNumber) : data.latest.chapterCount) : 0) },
    ...about.stats.filter((st) => !isRating(st.label) && !/^rank$/i.test(st.label) && !(single && /^pages$/i.test(st.label))),
  ].slice(0, 3);

  // Offline with no saved copy of this series, nothing of it on this device, or 18+ while locked: the plain
  // on-device list for it instead (it says what's there, and links to everything saved here).
  const savedHere = (deviceSaved ?? []).filter((c) => c.mangaId === mangaId);
  if (offline && deviceSaved !== null && (error || savedHere.length === 0 || (!adultUnlocked && (data?.adult || savedHere.some((c) => c.adult !== false))))) {
    return (
      <>
        <a className="back" href="#/" onClick={(e) => { e.preventDefault(); goBack(); }}>← Back</a>
        <h2>Saved on this device</h2>
        <OfflineHome adult={adultUnlocked} mangaId={mangaId} />
      </>
    );
  }

  return (
    <section className="seriesPage">
      {data && (
        <div
          className={`seriesBackdrop ${banner ? "banner" : ""}`}
          aria-hidden="true"
          style={{ backgroundImage: `url(${banner ? JSON.stringify(banner) : thumbnailUrl(mangaId)})` }}
        />
      )}
      <a className="back" href="#/" onClick={(e) => { e.preventDefault(); goBack(); }}>← Back</a>
      {data && <PinBar mangaId={mangaId} data={data} pinned={pinned} caughtUp={caughtUp} offline={offline} next={next} resume={resume} />}
      {error && (
        <LoadError mangaId={mangaId} error={error} errorDetail={errorDetail} offline={offline} others={others} onRetry={() => setAttempt((n) => n + 1)} onSwitched={() => seenSeries.clear()} />
      )}
      {!data && !error && <SeriesSkeleton />}
      {data && (
        <>
          <div className="seriesLayout">
            <div className="seriesLeft" ref={leftRef}>
              {/* The grid's small copy, already loaded if you came from one, shows until the full one is here. */}
              <img className="seriesCover" src={thumbnailUrl(mangaId, "full")} style={{ backgroundImage: `url(${thumbnailUrl(mangaId)})`, backgroundSize: "cover" }} alt="" width={300} height={450} />
              <aside className="seriesSide">
                <SideFacts data={data} counts={counts} status={status} year={info.year} author={author} artist={artist} single={single} />
                {managing && (
                  <ManageSheet
                    mangaId={mangaId}
                    data={data}
                    baka={baka}
                    dialog={manageDialog}
                    onAdultMark={changeAdultMark}
                    onVersions={versionsChanged}
                    onUnmerge={(m) => changeMerge(() => unmergeTitle(mangaId, m.key), `Unmerged ${tidyTitle(m.title)}.`)}
                    onDisplay={() => { setManaging(false); setEditing(true); }}
                    onMerge={() => { setManaging(false); setMerging(true); }}
                    collection={inCollection}
                    onCollection={data.adult && adultUnlocked ? async () => {
                      try {
                        const id = inCollection?.id ?? (await startCollection(mangaId)).id;
                        setManaging(false);
                        navigate(collectionHref(id, true));
                      } catch (e) {
                        toastError(e instanceof Error ? e.message : "Couldn't start a collection.");
                      }
                    } : null}
                    onMatch={() => { setManaging(false); setBakaPicking(true); }}
                    onClose={() => setManaging(false)}
                  />
                )}
                {bakaPicking && (
                  <BakaSheet
                    title={tidyTitle(data.manga.title)}
                    current={baka}
                    onClose={() => setBakaPicking(false)}
                    onPick={(id) => {
                      setBakaPicking(false);
                      void changeBaka(() => setMangaBaka(mangaId, id), id === null ? "Marked as not on MangaBaka." : "MangaBaka entry set.");
                    }}
                    onAuto={() => {
                      setBakaPicking(false);
                      void changeBaka(() => autoMangaBaka(mangaId), "Back to finding it automatically.");
                    }}
                  />
                )}
                {editing && (data.mergedWith ?? []).length > 0 && (
                  <DisplaySheet mangaId={mangaId} listings={data.mergedWith ?? []} preferred={data.preferredVersion ?? null} onChange={(c) => changeMerge(() => setDisplay(mangaId, c))} onVersions={versionsChanged} onClose={() => setEditing(false)} />
                )}
                {merging && (
                  <MergeSheet
                    title={data.manga.title}
                    selfIds={[mangaId, ...(data.mergedWith ?? []).map((m) => m.mangaId).filter((x): x is number => typeof x === "number"), ...(others ?? []).map((a) => a.mangaId)]}
                    selfTitles={[data.manga.title, data.sourceTitle ?? data.manga.title, ...(data.mergedWith ?? []).map((m) => m.title)]}
                    onClose={() => setMerging(false)}
                    onPick={(t, otherId) => {
                      setMerging(false);
                      void changeMerge(() => mergeTitle(mangaId, t, otherId), `Merged with ${tidyTitle(t)}.`);
                    }}
                  />
                )}
                {comparing && (
                  <CompareSheet
                    a={comparing[0]}
                    b={comparing[1]}
                    onClose={() => setComparing(null)}
                    onMerged={() => {
                      const otherId = comparing[1].mangaId;
                      setComparing(null);
                      setSameSeries((l) => l.filter((y) => y.mangaId !== otherId));
                      void changeMerge(async () => {
                        const d = await series(mangaId);
                        return { mergedWith: d.mergedWith ?? [], title: d.manga.title, description: d.manga.description ?? null, about: d.about };
                      }).then(versionsChanged);
                    }}
                  />
                )}
                {others && others.length > 0 && <AlsoOn data={data} others={others} />}
                <TrackerLinkCard mangaId={mangaId} title={data.manga.title} />
              </aside>
            </div>

            <div className="seriesRight">
              <div className="card seriesIntro">
                <h2>{tidyTitle(data.manga.title)}</h2>
                {(fullTitles.length > 0) && <AltTitles titles={fullTitles} open={fullAlt} onToggle={() => setFullAlt((v) => !v)} />}
                {(rank || ratings.length > 0 || data.version) && (
                  <ul className="ratingRow">
                    {data.version && (
                      <li className={`tag verTag ${data.preferredVersion && data.version.toLowerCase() === data.preferredVersion.toLowerCase() ? "pref" : ""}`} title="This listing's version">{data.version}</li>
                    )}
                    {rank && <li className="rankBadge" title={`From ${data.manga.sourceName ?? "the source"}`}>Rank {rank.value}</li>}
                    {ratings.map((r) => (
                      <li key={r.label} className="ratingChip" title={r.title}>
                        <strong>★ {r.value}</strong> <span>{r.label}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {about.body && (
                  <div className="descWrap">
                    <p className={`desc ${fullDesc ? "" : "clamped"}`} ref={descRef}>{about.body}</p>
                    {(descCut || fullDesc) && (
                      <button type="button" className="linkish" onClick={() => setFullDesc((v) => !v)}>
                        {fullDesc ? "Show less" : "Show more"}
                      </button>
                    )}
                  </div>
                )}
                <Tags
                  data={data}
                  genres={genres}
                  facets={about.facets ?? []}
                  baka={baka}
                  bakaExtra={bakaExtra}
                  tagsShown={tagsShown}
                  tagsHidden={tagsHidden}
                  allTags={allTags}
                  setAllTags={setAllTags}
                  starring={starring}
                  setStarring={setStarring}
                  primarying={primarying}
                  setPrimarying={setPrimarying}
                  favs={favs}
                  favKeys={favKeys}
                  toggleFav={toggleFav}
                  isPrimary={isPrimary}
                  togglePrimary={togglePrimary}
                />
                {baka?.match && (baka.match.contentRating === "erotica" || baka.match.contentRating === "pornographic") && !data.adult && !data.markedSafe && !bakaAdultKept && (
                  <div className="bakaAdult small" role="note">
                    <span>MangaBaka rates this {baka.match.contentRating}. Move it to 18+?</span>
                    <span className="bakaAdultActions">
                      <button type="button" className="button small" onClick={() => changeAdultMark(true)}>Mark as 18+</button>
                      <button type="button" className="button small secondary" onClick={() => void keepNotAdult()} title="Keeps it out of 18+ and stops this question">Keep it here</button>
                    </span>
                  </div>
                )}
              </div>

              <div className="seriesActions" ref={actionsRef}>
                <div className="actions">
                  {data.chapters.length > 0 &&
                    (caughtUp ? (
                      <span className="button caughtUp" title={offline || !resume ? "You've read every chapter saved on this device." : `You've read up to ${chapterLabel(resume)}, the newest chapter.`}>{offline ? "All read ✓" : "Caught up ✓"}</span>
                    ) : (
                      <a className="button" href={readHref(mangaId, (next ?? resume ?? data.chapters[0]).id)}>
                        {onPage ? `Continue page ${onPage}` : next ? `Next: ${chapterLabel(next)}` : resume ? `Continue ${chapterLabel(resume)}` : "Start reading"}
                      </a>
                    ))}
                  {!offline && (
                  <>
                  <button type="button" className="button secondary" onClick={toggleLibrary}>
                    {data.inLibrary ? "In library ✓" : "Add to library"}
                  </button>
                  <button
                    type="button"
                    className={`button secondary likeBtn ${data.liked ? "on" : ""}`}
                    onClick={toggleLike}
                    aria-pressed={data.liked === true}
                    aria-label="Like"
                    title={data.liked ? "Liked: For you suggests more like this (tap to undo)" : "Like it: For you suggests more like this"}
                  >
                    <span aria-hidden="true">{data.liked ? "♥" : "♡"}</span>
                    <span className="likeLabel"> {data.liked ? "Liked" : "Like"}</span>
                  </button>
                  <button type="button" className="button secondary manageBtn" onClick={() => setManaging(true)} aria-haspopup="dialog" aria-label="Manage series" title="18+, version, merged listings, MangaBaka match">
                    <span aria-hidden="true">⋯</span>
                    <span className="manageLabel"> Manage</span>
                  </button>
                  </>
                  )}
                </div>
                {data.inLibrary && shelves.length > 0 && (
                  <div className="chips shelfPick" aria-label="Shelves">
                    {shelves.map((c) => {
                      const on = (data.categories ?? []).includes(c.id);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          className={`chip small ${on ? "on" : ""}`}
                          aria-pressed={on}
                          onClick={() => {
                            const ids = on ? (data.categories ?? []).filter((x) => x !== c.id) : [...(data.categories ?? []), c.id];
                            setData((d) => (d ? { ...d, categories: ids } : d));
                            setSeriesCategories(mangaId, ids).catch(() => setData(rawData));
                          }}
                        >
                          {on ? "✓ " : ""}{c.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {inCollection && <CollectionStrip collection={inCollection} />}

              {single && !data.saved ? (
                <OneChapter
                  mangaId={mangaId}
                  chapter={data.chapters[0]}
                  read={readIds.has(data.chapters[0].id)}
                  state={states[data.chapters[0].id]}
                  onMark={(r) => void mark([data.chapters[0].id], r)}
                  onDownload={() => download(data.manga, [data.chapters[0]])}
                  onPages={setPageCount}
                  leftRef={leftRef}
                />
              ) : (
              <ChapterList
                mangaId={mangaId}
                data={data}
                others={others}
                offline={offline}
                listRef={listRef}
                listMax={listMax}
                rows={rows}
                listed={listed}
                unread={unread}
                skipped={skipped}
                readIds={readIds}
                onDevice={onDevice}
                selected={selected}
                setSelected={setSelected}
                picked={picked}
                allPicked={allPicked}
                pick={pick}
                clearPicks={clearPicks}
                newestFirst={newestFirst}
                setNewestFirst={setNewestFirst}
                jump={jump}
                setJump={setJump}
                refreshing={refreshing}
                staleNote={staleNote}
                onRetry={() => setAttempt((n) => n + 1)}
                copyChoices={copyChoices}
                copyShown={copyShown}
                pickCopy={pickCopy}
                mark={mark}
                offer={offer}
                setOffer={setOffer}
                states={states}
                download={download}
                toDownload={toDownload}
                working={working}
                current={current}
                cancelling={cancelling}
                cancelDownloads={cancelDownloads}
                nextForPhone={nextForPhone}
                phoneSaving={phoneSaving}
                phoneLabel={phoneLabel}
                saveToPhone={saveToPhone}
                onSwitched={() => seenSeries.clear()}
              />
              )}
            </div>
          </div>

          {sameSeries.length > 0 && data && <SameSeriesCard mangaId={mangaId} data={data} sameSeries={sameSeries} setSameSeries={setSameSeries} setComparing={setComparing} />}
          <SimilarSection similarGroups={similarGroups} primaryInfo={primaryInfo} basedOn={basedOn} subsetTry={subsetTry} setSubsetTry={setSubsetTry} facetRows={facetRows} />
        </>
      )}
    </section>
  );
}
