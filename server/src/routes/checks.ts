import { checkLibrary, SourceTurns } from "../checker.js";
import { type ChapterInfo, type EngineSource, fetchMangaDetails, fetchStoredChapters, groupKey, inScope, listSources, searchAll } from "../search.js";
import { oneCopyEach } from "../copies.js";
import type { DownloadRow, SwitchOffer } from "../store.js";
import { type AppContext, shown } from "./context.js";

export interface Checks {
  autoDeleteFor: (mangaId: number) => number;
  autoDownloadFor: (mangaId: number) => Promise<number>;
}

export function checksRoutes(ctx: AppContext): Checks {
  const { app, config, store, fetchImpl, notify, gate, downloader, scopeFor, report } = ctx;

  /**
   * The other listings of a library series that Sapphire already knows (found together in "Also on", or
   * merged), with their chapter numbers. No searching: only listings seen before. At most 4 per series,
   * on sources in its scope, and only ones sharing most chapter numbers (so it's the same series).
   */
  async function otherSourcesOf(mangaId: number, ownNumbers: number[], turns: SourceTurns): Promise<{ mangaId: number; sourceName: string; numbers: number[] }[]> {
    const item = store.libraryItem(mangaId);
    if (!item) return [];
    const titles = [item.title, ...ctx.merges.mergedWith(item.title).map((m) => m.title)];
    const keys = [...new Set(titles.map(groupKey))];
    const sources = await listSources(config, fetchImpl).catch(() => [] as EngineSource[]);
    const allowed = new Set(sources.filter((x) => inScope(x, item.adult ? "all" : "safe")).map((x) => x.id));
    const listings = store
      .seenListings(keys)
      .filter((l) => l.mangaId !== mangaId && l.sourceId !== item.sourceId && allowed.has(l.sourceId))
      .filter((l, i, all) => all.findIndex((x) => x.mangaId === l.mangaId) === i)
      .slice(0, 4);
    const own = new Set(ownNumbers.filter((n) => n >= 0));
    const out: { mangaId: number; sourceName: string; numbers: number[] }[] = [];
    for (const l of listings) {
      try {
        const list = await turns.run(l.sourceId, () => {
          ctx.series.chapterCache.delete(l.mangaId);
          return ctx.series.chaptersFor(l.mangaId);
        });
        const numbers = list.map((c) => c.chapterNumber).filter((n) => n >= 0);
        const shared = numbers.filter((n) => own.has(n)).length / Math.max(1, own.size);
        if (own.size < 3 || shared >= 0.6) {
          const version = store.versionOf(l.mangaId);
          out.push({ mangaId: l.mangaId, sourceName: version && version !== store.versionOf(mangaId) ? `${l.sourceName} (${version})` : l.sourceName, numbers });
        }
      } catch {
        // That source is having a bad day; try again next check.
      }
    }
    return out;
  }

  // Re-reads every library series from its source; the same check the scheduler runs.
  // One check runs at a time: asking for another joins it, and one you asked for yourself (no pauses) hurries it.
  let checking: Promise<unknown> | null = null;
  let turns = new SourceTurns(0);
  /** How far the running (or last) check is; 18+ series are counted apart, so a locked browser isn't told of them. */
  let progress = { safe: { done: 0, total: 0, failed: 0 }, adult: { done: 0, total: 0, failed: 0 } };
  const checkStatus = (unlocked: boolean) => {
    const sides = unlocked ? [progress.safe, progress.adult] : [progress.safe];
    const sum = (key: "done" | "total" | "failed") => sides.reduce((n, x) => n + x[key], 0);
    return { running: checking !== null, done: sum("done"), total: sum("total"), failed: sum("failed") };
  };
  const runCheck = (pauseMs = 3000) => {
    if (checking) {
      if (pauseMs === 0) turns.hurry();
      return checking as ReturnType<typeof checkLibrary>;
    }
    turns = new SourceTurns(pauseMs);
    const total = store.library(true);
    const adult = total.filter((i) => i.adult).length;
    progress = { safe: { done: 0, total: total.length - adult, failed: 0 }, adult: { done: 0, total: adult, failed: 0 } };
    checking = checkLibrary({
      config,
      store,
      notify,
      turns,
      onChecked: (item, ok) => {
        const side = item.adult ? progress.adult : progress.safe;
        side.done++;
        if (!ok) side.failed++;
      },
      log: app.log,
      loadNumbers: async (id) => {
        ctx.series.chapterCache.delete(id);
        const numbers = (await ctx.series.chaptersFor(id)).map((c) => c.chapterNumber);
        // Older library entries have no genres yet; fill them in so "For you" can learn from them.
        if (!store.genresKnown(id)) {
          await fetchMangaDetails(config, id, fetchImpl).then((m) => store.setGenres(id, m.genre), () => {});
        }
        return numbers;
      },
      elsewhere: otherSourcesOf,
    })
      .then((r) => {
        // After the check: keep reading series a few chapters ahead, and move caught-up series to
        // whichever source is furthest ahead. Runs in the background so a manual refresh isn't held up.
        void afterCheck().catch((err) => app.log.warn(err, "after-check tasks failed"));
        return r;
      })
      .finally(() => {
        checking = null;
      });
    return checking as ReturnType<typeof checkLibrary>;
  };

  // --- Automation: auto-download and auto-switch -------------------------------------------------
  type Automation = { autoDownload: number; autoSwitch: boolean; autoDelete: boolean };
  function automation(): Automation {
    try {
      const v = JSON.parse(store.getSetting("automation") ?? "{}") as Partial<Automation>;
      return {
        autoDownload: Number.isInteger(v.autoDownload) ? Math.min(10, Math.max(0, v.autoDownload!)) : 3,
        autoSwitch: v.autoSwitch !== false,
        autoDelete: v.autoDelete !== false,
      };
    } catch {
      return { autoDownload: 3, autoSwitch: true, autoDelete: true };
    }
  }
  app.get("/api/settings/automation", async () => automation());
  app.put<{ Body: Partial<Automation> }>("/api/settings/automation", async (req, reply) => {
    const next = { ...automation(), ...req.body };
    if (!Number.isInteger(next.autoDownload) || next.autoDownload < 0 || next.autoDownload > 10 || typeof next.autoSwitch !== "boolean" || typeof next.autoDelete !== "boolean") {
      return reply.code(400).send({ error: "autoDownload is 0 to 10; autoSwitch and autoDelete are true or false." });
    }
    store.setSetting("automation", JSON.stringify({ autoDownload: next.autoDownload, autoSwitch: next.autoSwitch, autoDelete: next.autoDelete }));
    return next;
  });

  /** Queues the next few unread chapters of a series you're reading, so they're on the NAS before you get there. */
  async function autoDownloadFor(mangaId: number): Promise<number> {
    const n = automation().autoDownload;
    if (n === 0) return 0;
    const item = store.libraryItem(mangaId);
    if (!item?.progress) return 0;
    const all = await ctx.series.chaptersFor(mangaId);
    const read = new Set(store.readChapterIds(mangaId));
    // One copy per chapter (official first); a number read under another copy counts as read.
    const chapters = oneCopyEach(all, store.getSetting(`chapter_copies.${mangaId}`));
    const readNumbers = new Set(all.filter((c) => read.has(c.id)).map((c) => c.chapterNumber));
    const placeNumber = item.progress.chapterNumber;
    const at = chapters.findIndex((c) => c.id === item.progress!.chapterId || (c.chapterNumber >= 0 && c.chapterNumber === placeNumber));
    const ahead = chapters
      .slice(Math.max(0, at))
      .filter((c) => !read.has(c.id) && !(c.chapterNumber >= 0 && readNumbers.has(c.chapterNumber)))
      .slice(0, n)
      // One that failed every try stays failed until you retry it, so a dead chapter isn't asked for on every check.
      .filter((c) => !store.getDownload(c.id));
    if (ahead.length === 0) return 0;
    const queued = store.queueDownloads(
      { mangaId, title: item.title, sourceName: item.sourceName, adult: item.adult },
      ahead.map((c) => ({ id: c.id, name: c.name, number: c.chapterNumber })),
    );
    downloader.kick();
    return queued;
  }

  /** Frees NAS space: removes every downloaded chapter of a series that you've read, the last one you finished too (Dan, Nov 25). */
  function autoDeleteFor(mangaId: number): number {
    const readIds = new Set(store.readChapterIds(mangaId));
    // By number too: a download made under an id the engine has since replaced is still that chapter.
    const readNumbers = store.readNumbersOf(mangaId);
    const read = { has: (d: DownloadRow) => readIds.has(d.chapterId) || (d.chapterNumber >= 0 && readNumbers.has(d.chapterNumber)) };
    // A failed download of a chapter you've read has nothing left to retry, whatever the auto-delete setting.
    for (const d of store.downloads(true, mangaId)) if ((d.status === "failed" || (d.status === "queued" && d.retryAt)) && read.has(d)) downloader.remove(d.chapterId);
    if (!automation().autoDelete) return 0;
    let removed = 0;
    for (const d of store.downloads(true, mangaId)) {
      if (d.status === "done" && read.has(d)) {
        downloader.remove(d.chapterId);
        removed++;
      }
    }
    return removed;
  }

  /**
   * For a series you're caught up on, looks for the same series on your other sources and, if one is
   * further ahead (and clearly the same series: it has most of the same chapter numbers), moves the
   * library entry there, carrying over read chapters, your place and categories.
   */
  async function autoSwitchFor(mangaId: number): Promise<{ from: string | null; to: string; latest: number; kind: NonNullable<SwitchOffer["kind"]>; toVersion: string | null } | null> {
    const item = store.libraryItem(mangaId);
    if (!item || item.unread !== 0 || item.latestNumber === null) return null;
    const key = `autoswitch.checked.${mangaId}`;
    if (Date.now() - Date.parse(store.getSetting(key) ?? "0") < 20 * 3600 * 1000) return null;
    store.setSetting(key, new Date().toISOString());
    // Merged series are listed under other names too (often the other versions), so look each one up.
    const names = [...new Set([item.title, ...ctx.merges.mergedWith(item.title).map((m) => m.title)])].slice(0, 4);
    const found = await Promise.all(names.map((n) => searchAll(config, n, { fetchImpl, onResult: report, scope: item.adult ? "all" : "safe" }).catch(() => null)));
    const hits = found
      .flatMap((f) => f?.groups.find((g) => g.key === groupKey(item.title))?.hits ?? [])
      .filter((h, i, all) => all.findIndex((x) => x.mangaId === h.mangaId) === i)
      .filter((h) => h.mangaId !== mangaId && h.sourceId !== item.sourceId)
      .slice(0, 6);
    const mine = (await ctx.series.chaptersFor(mangaId)).filter((c) => c.chapterNumber >= 0);
    const mineNumbers = new Set(mine.map((c) => c.chapterNumber));
    const candidates: { hit: (typeof hits)[number]; latest: number; version: string | null }[] = [];
    for (const hit of hits) {
      try {
        const chapters = await ctx.series.chaptersFor(hit.mangaId);
        const numbers = new Set(chapters.filter((c) => c.chapterNumber >= 0).map((c) => c.chapterNumber));
        const latest = Math.max(-1, ...numbers);
        const overlap = [...mineNumbers].filter((n) => numbers.has(n)).length / Math.max(1, mineNumbers.size);
        if (overlap >= 0.7) candidates.push({ hit, latest, version: store.versionOf(hit.mangaId) });
      } catch {
        // That source is having a bad day.
      }
    }
    const myVersion = store.versionOf(mangaId);
    const preferred = ctx.merges.preferredVersionFor(item.title, [mangaId, ...candidates.map((c) => c.hit.mangaId)]);
    const furthest = (list: typeof candidates) => list.reduce<(typeof candidates)[number] | null>((a, c) => (!a || c.latest > a.latest ? c : a), null);
    let pick: { c: (typeof candidates)[number]; kind: NonNullable<SwitchOffer["kind"]> } | null = null;
    // Reading another version than the one you prefer: offer the way back once it has caught up.
    if (preferred && !ctx.merges.sameVersion(myVersion, preferred)) {
      const back = furthest(candidates.filter((c) => ctx.merges.sameVersion(c.version, preferred) && c.latest >= item.latestNumber!));
      if (back) pick = { c: back, kind: "back" };
    }
    if (!pick) {
      const same = furthest(candidates.filter((c) => ctx.merges.sameVersion(c.version, myVersion) && c.latest > item.latestNumber!));
      if (same) pick = { c: same, kind: "ahead" };
    }
    if (!pick) {
      // Only another version has the newer chapters: say so, so you can decide.
      const other = furthest(candidates.filter((c) => !ctx.merges.sameVersion(c.version, myVersion) && c.latest > item.latestNumber!));
      if (other) pick = { c: other, kind: "other-version" };
    }
    if (!pick) return null;
    // Asks first: the move happens when you accept it on the Updates page.
    const offered = store.offerSwitch({
      mangaId,
      toMangaId: pick.c.hit.mangaId,
      toSourceId: pick.c.hit.sourceId,
      toSourceName: pick.c.hit.sourceName,
      toLatest: pick.c.latest,
      fromLatest: item.latestNumber,
      kind: pick.kind,
      toVersion: pick.c.version,
    });
    return offered ? { from: item.sourceName, to: pick.c.hit.sourceName, latest: pick.c.latest, kind: pick.kind, toVersion: pick.c.version } : null;
  }

  async function afterCheck(): Promise<void> {
    const { autoSwitch } = automation();
    for (const item of store.library(true)) {
      if (autoSwitch) {
        try {
          const moved = await autoSwitchFor(item.mangaId);
          if (moved) {
            app.log.info(moved, `${item.mangaId} is further ahead on another source`);
            const latest = Number.isInteger(moved.latest) ? moved.latest : moved.latest.toFixed(1);
            await notify?.({
              title: item.adult ? "Sapphire" : item.title,
              message: item.adult
                ? "A series in your 18+ library is further ahead on another source"
                : moved.kind === "back"
                  ? `${moved.toVersion ?? "Your preferred version"} has caught up on ${moved.to}. Tap to move back.`
                  : moved.kind === "other-version"
                    ? `Up to chapter ${latest} is out in the ${moved.toVersion ?? "other"} version on ${moved.to}.`
                    : `${moved.to} has up to chapter ${latest}. Tap to move it there.`,
              click: config.publicUrl ? `${config.publicUrl}/#/updates` : undefined,
            }).catch(() => {});
          }
        } catch (err) {
          app.log.warn(err, `auto-switch failed for ${item.mangaId}`);
        }
      }
      await autoDownloadFor(item.mangaId).catch(() => 0);
      autoDeleteFor(item.mangaId);
    }
  }

  // "Further ahead elsewhere" suggestions, shown on the Updates page.
  app.get("/api/switch-offers", async (req) => ({
    offers: shown(store.switchOffers(gate.unlocked(req.headers.cookie))).map((o) => ({ ...o, fromVersion: store.versionOf(o.mangaId) })),
  }));
  app.post<{ Params: { id: string } }>("/api/switch-offers/:id/dismiss", async (req) => {
    store.dismissSwitchOffer(Number(req.params.id));
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/api/switch-offers/:id/accept", async (req, reply) => {
    const id = Number(req.params.id);
    const offer = store.getSwitchOffer(id);
    const item = store.libraryItem(id);
    if (!offer || !item) return reply.code(404).send({ error: "That suggestion is gone." });
    if (item.adult && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    try {
      const [from, to] = await Promise.all([ctx.series.chaptersOrSaved(id), ctx.series.chaptersFor(offer.toMangaId)]);
      store.switchSource(
        id,
        { mangaId: offer.toMangaId, sourceId: offer.toSourceId, sourceName: offer.toSourceName, title: item.title },
        { from, to: to.map((c) => ({ id: c.id, chapterNumber: c.chapterNumber, name: c.name })) },
      );
      store.recordSeriesMeta(offer.toMangaId, item.title, offer.toSourceName, item.adult);
      store.clearSwitchOffer(id);
      return { mangaId: offer.toMangaId };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Couldn't load the chapters from the other source." });
    }
  });

  /**
   * Moves a series to another listing of it by hand ("Switch source" when its source can't be reached). In the
   * library, the entry, shelves and place move; otherwise reading just continues there (read chapters are matched by
   * number either way). Needs nothing from the old source. Says which chapter there has `chapterNumber`, if any.
   */
  app.post<{ Params: { id: string }; Body: { to?: unknown; chapterNumber?: unknown } }>("/api/manga/:id/switch", async (req, reply) => {
    const id = Number(req.params.id);
    const toId = req.body?.to;
    if (!Number.isInteger(id) || id < 0 || !Number.isInteger(toId) || toId === id) return reply.code(400).send({ error: "Pick a source." });
    const item = store.libraryItem(id);
    const title = item?.title ?? store.knownTitle(id) ?? (await ctx.series.detailsFor(id).catch(() => null))?.title;
    // Only listings found as this same series ("Also on").
    const target = title ? store.seenListings([groupKey(title)]).find((l) => l.mangaId === toId && groupKey(l.title) === groupKey(title)) : undefined;
    if (!title || !target) return reply.code(404).send({ error: "That source doesn't have this series." });
    const sources = await listSources(config, fetchImpl).catch(() => [] as EngineSource[]);
    const unlocked = gate.unlocked(req.headers.cookie);
    if (!unlocked && (store.knownAdult(target.mangaId) || !sources.some((x) => x.id === target.sourceId && inScope(x, scopeFor(req))))) {
      return reply.code(403).send({ error: "18+ mode is locked." });
    }
    try {
      const to = await ctx.series.chaptersOrSaved(target.mangaId);
      if (item) {
        const from = await fetchStoredChapters(config, id, fetchImpl).catch(() => [] as ChapterInfo[]);
        ctx.series.syncReading(id, from);
        store.switchSource(
          id,
          { mangaId: target.mangaId, sourceId: target.sourceId, sourceName: target.sourceName, title: item.title },
          { from, to: to.map((c) => ({ id: c.id, chapterNumber: c.chapterNumber, name: c.name })) },
        );
        store.recordSeriesMeta(target.mangaId, item.title, target.sourceName, item.adult);
        store.clearSwitchOffer(id);
      }
      ctx.series.syncReading(target.mangaId, to);
      const n = req.body?.chapterNumber;
      return { mangaId: target.mangaId, chapterId: (typeof n === "number" ? ctx.series.sameNumber(target.mangaId, to, n)?.id : undefined) ?? null, inLibrary: !!item };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Couldn't load the chapters from the other source." });
    }
  });
  app.decorate("runCheck", runCheck);

  // Starts a check and answers at once; the page then asks how far it is.
  app.post("/api/library/check", async (req, reply) => {
    void runCheck(0).catch((err: unknown) => app.log.warn(err, "library check failed"));
    return reply.code(202).send(checkStatus(gate.unlocked(req.headers.cookie)));
  });
  app.get("/api/library/check", async (req) => checkStatus(gate.unlocked(req.headers.cookie)));

  // The same check as one long request, for a copy of the app from before the two above.
  app.post("/api/library/refresh", async (req) => {
    const unlocked = gate.unlocked(req.headers.cookie);
    const result = await runCheck(0);
    return { items: shown(store.library(unlocked)), failed: result.failed };
  });

  return { autoDeleteFor, autoDownloadFor };
}
