import type { Config } from "./config.js";
import type { Notifier } from "./notify.js";
import type { Store } from "./store.js";

const chapterWord = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/**
 * Gives each source site one request at a time, with a pause between them, while different sites are asked
 * side by side. `hurry()` drops the pauses, also the ones being waited out (you tapped Check while the
 * scheduled check was running).
 */
export class SourceTurns {
  private readonly last = new Map<string, Promise<unknown>>();
  private rush!: () => void;
  private readonly rushed = new Promise<void>((resolve) => (this.rush = resolve));
  constructor(private pauseMs: number) {}

  hurry(): void {
    this.pauseMs = 0;
    this.rush();
  }

  run<T>(sourceId: string, job: () => Promise<T>): Promise<T> {
    const before = this.last.get(sourceId);
    const turn = (async () => {
      if (before) {
        await before.catch(() => undefined);
        if (this.pauseMs > 0) await this.pause();
      }
      return job();
    })();
    this.last.set(sourceId, turn);
    return turn;
  }

  private async pause(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([new Promise((r) => (timer = setTimeout(r, this.pauseMs))), this.rushed]);
    clearTimeout(timer);
  }
}

/** Sites checked side by side. More would only load the NAS and the engine at the same moment. */
const LANES = 4;

/**
 * Re-reads every library series from its source and sends a push for each series you were
 * caught up on that now has a newer chapter. Different sources are checked side by side; one source's
 * series go one at a time, with a pause between them, so no site is hit with everything at once.
 */
export async function checkLibrary(opts: {
  config: Config;
  store: Store;
  loadNumbers: (mangaId: number) => Promise<number[]>;
  notify: Notifier | null;
  /**
   * The same series on your other sources (Also on, merged listings) with their chapter numbers, for
   * series you're caught up on: a chapter out there first gets an update and an alert too.
   */
  elsewhere?: (mangaId: number, ownNumbers: number[], turns: SourceTurns) => Promise<{ mangaId: number; sourceName: string; numbers: number[] }[]>;
  pauseMs?: number;
  /** The queue per source, when the caller wants to `hurry()` it. */
  turns?: SourceTurns;
  /** Told about each series once it's done. */
  onChecked?: (item: { mangaId: number; adult: boolean }, ok: boolean) => void;
  log?: { info: (o: unknown, m?: string) => void; warn: (o: unknown, m?: string) => void };
}): Promise<{ checked: number; failed: number[]; alerts: number }> {
  const { config, store, loadNumbers, notify, elsewhere, turns = new SourceTurns(opts.pauseMs ?? 3000), onChecked, log } = opts;
  const failed: number[] = [];
  let alerts = 0;
  const items = store.library(true);
  const check = async (item: (typeof items)[number]): Promise<void> => {
    /** Looks at the series' other sources; returns 1 if an alert went out. */
    const checkElsewhere = async (ownLatest: number, ownNumbers: number[]): Promise<number> => {
      const seenKey = `elsewhere.${item.mangaId}`;
      const announced = Number(store.getSetting(seenKey) ?? "-1");
      const others = await elsewhere!(item.mangaId, ownNumbers, turns).catch(() => []);
      let best: { mangaId: number; sourceName: string; latest: number; count: number } | null = null;
      for (const o of others) {
        const latest = Math.max(-1, ...o.numbers);
        if (latest > ownLatest && latest > announced && (!best || latest > best.latest)) {
          best = { mangaId: o.mangaId, sourceName: o.sourceName, latest, count: o.numbers.filter((n) => n > ownLatest).length };
        }
      }
      if (!best) return 0;
      store.setSetting(seenKey, String(best.latest));
      store.addUpdate({ mangaId: best.mangaId, title: item.title, sourceName: best.sourceName, adult: item.adult, latestNumber: best.latest, newCount: best.count, caughtUp: true, elsewhere: true });
      if (!notify) return 0;
      try {
        await notify({
          title: item.adult ? "Sapphire" : item.title,
          message: item.adult
            ? "New chapter on another source in your 18+ library"
            : `Chapter ${chapterWord(best.latest)} is out on ${best.sourceName}${item.sourceName ? ` (not on ${item.sourceName} yet)` : ""}`,
          click: config.publicUrl ? `${config.publicUrl}/#/series/${best.mangaId}` : undefined,
        });
        return 1;
      } catch (err) {
        log?.warn(err, "couldn't send the push notification");
        return 0;
      }
    };
    try {
      const numbers = await turns.run(item.sourceId, () => loadNumbers(item.mangaId));
      store.setChapterNumbers(item.mangaId, numbers);
      const after = store.libraryItem(item.mangaId);
      const wasCaughtUp = item.unread === 0 && item.latestNumber !== null;
      const isNew = item.unread !== null && item.latestNumber !== null && !!after && after.latestNumber !== null && after.latestNumber > item.latestNumber;
      // Highest chapter already announced from another source, so it isn't announced twice.
      const seenKey = `elsewhere.${item.mangaId}`;
      const announced = Number(store.getSetting(seenKey) ?? "-1");
      if (!isNew) {
        if (elsewhere && after && after.unread === 0 && after.latestNumber !== null) {
          alerts += await checkElsewhere(after.latestNumber, numbers);
        }
        return;
      }
      const fresh = numbers.filter((n) => n > item.latestNumber!).length;
      store.addUpdate({
        mangaId: item.mangaId,
        title: item.title,
        sourceName: item.sourceName,
        adult: item.adult,
        latestNumber: after!.latestNumber!,
        newCount: fresh,
        caughtUp: wasCaughtUp,
      });
      if (!notify || !wasCaughtUp || announced >= after!.latestNumber!) return;
      try {
        await notify({
          // Titles from the 18+ library stay out of lock-screen notifications.
          title: item.adult ? "Sapphire" : item.title,
          message: item.adult
            ? "New chapter in your 18+ library"
            : fresh > 1
              ? `${fresh} new chapters, latest Ch. ${chapterWord(after!.latestNumber!)}`
              : `Chapter ${chapterWord(after!.latestNumber!)} is out`,
          click: config.publicUrl ? `${config.publicUrl}/#/series/${item.mangaId}` : undefined,
        });
        alerts++;
      } catch (err) {
        log?.warn(err, "couldn't send the push notification");
      }
    } catch (err) {
      log?.warn(err, `couldn't check series ${item.mangaId}`);
      failed.push(item.mangaId);
    }
  };
  const bySource = new Map<string, typeof items>();
  for (const item of items) bySource.set(item.sourceId, [...(bySource.get(item.sourceId) ?? []), item]);
  const lanes = [...bySource.values()].sort((a, b) => b.length - a.length);
  await Promise.all(
    Array.from({ length: Math.min(LANES, lanes.length) }, async () => {
      for (let lane = lanes.shift(); lane; lane = lanes.shift()) {
        for (const item of lane) {
          await check(item);
          onChecked?.(item, !failed.includes(item.mangaId));
        }
      }
    }),
  );
  return { checked: items.length, failed, alerts };
}
