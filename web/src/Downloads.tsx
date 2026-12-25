import { Loading } from "./Loading";
import { ProgressBar } from "./progress";
import { tidyTitle } from "./titles";
import { toast, toastError } from "./toast";
import { useEffect, useMemo, useState } from "react";
import { clearQueue, downloads, downloadsPollMs, type QueueOverview, removeDownload, removeSeriesDownloads, resting, retryDownload, thumbnailUrl, type DownloadRow } from "./api";
import { readHref, seriesHref } from "./route";
import { autoRemoveOn, offlineSupported, removeOffline, setAutoRemove, useOfflineChapters } from "./offline";
import { pendingCount } from "./connection";
import { size, useSpace } from "./storageSpace";

const label = (d: DownloadRow) => (d.chapterNumber >= 0 ? `Ch. ${Number.isInteger(d.chapterNumber) ? d.chapterNumber : d.chapterNumber.toFixed(1)}` : d.chapterName);

/** What a chapter that isn't downloading right now is up to. */
function stateText(d: DownloadRow): string {
  if (d.status === "done") return size(d.bytes);
  if (d.status === "failed") return `failed: ${d.error ?? "unknown error"}`;
  if (!resting(d)) return "waiting";
  const at = new Date(d.retryAt!).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.error ? `trying again at ${at} (${d.error})` : `waiting for ${d.sourceName ?? "the source"}, next try at ${at}`;
}

/** Chapters saved on the NAS, readable without asking the source site. */
export function Downloads({ adultOn = false }: { adultOn?: boolean }) {
  const [items, setItems] = useState<DownloadRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [queue, setQueue] = useState<QueueOverview | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    downloads().then(
      (r) => {
        if (cancelled) return;
        setItems(r.items);
        setTotal(r.totalBytes);
        setQueue(r.queue ?? null);
        const again = downloadsPollMs(r.items);
        if (again !== null) timer = window.setTimeout(() => setTick((t) => t + 1), again);
      },
      (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load downloads."),
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tick]);

  const series = useMemo(() => {
    const by = new Map<number, { title: string; sourceName: string | null; rows: DownloadRow[] }>();
    for (const d of items ?? []) {
      const s = by.get(d.mangaId) ?? { title: d.mangaTitle, sourceName: d.sourceName, rows: [] };
      s.rows.push(d);
      by.set(d.mangaId, s);
    }
    return [...by.entries()];
  }, [items]);

  async function act(fn: () => Promise<unknown>, done: string) {
    try {
      await fn();
      toast(done);
    } catch (e) {
      toastError(e instanceof Error ? e.message : "That didn't work.");
    }
    setTick((t) => t + 1);
  }

  if (error && !items) return <p className="bad">{error}</p>;
  if (!items) return <Loading label="Loading downloads…" />;

  return (
    <>
      {queue && <QueueCard q={queue} onClear={() => act(clearQueue, `Cleared ${queue.waitingCount} waiting chapter${queue.waitingCount === 1 ? "" : "s"}.`)} />}
      <OnThisDevice adultOn={adultOn} />
      <h3>On the NAS</h3>
      {items.length === 0 && <p className="muted">Nothing downloaded yet. Use the ⬇ button on a chapter, in the chapter list or while reading.</p>}
      {items.length > 0 && (
        <p className="muted">
          {items.filter((d) => d.status === "done").length} chapters saved, {size(total)} on the NAS.
        </p>
      )}
      {error && <p className="bad">{error}</p>}
      {series.map(([mangaId, s]) => {
        const done = s.rows.filter((d) => d.status === "done");
        return (
          <section key={mangaId} className="card dlSeries">
            <div className="dlHead">
              <img src={thumbnailUrl(mangaId, "small")} alt="" width={56} height={80} loading="lazy" />
              <div className="info">
                <a href={seriesHref(mangaId)} className="libTitle">{tidyTitle(s.title)}</a>
                <p className="muted">
                  {s.sourceName ? `${s.sourceName} · ` : ""}
                  {done.length} saved · {size(done.reduce((n, d) => n + d.bytes, 0))}
                </p>
                <button type="button" className="linkish" onClick={() => act(() => removeSeriesDownloads(mangaId), `Removed ${done.length} saved chapter${done.length === 1 ? "" : "s"} of ${tidyTitle(s.title)} from the NAS.`)}>Remove all</button>
              </div>
            </div>
            <ul className="extList">
              {s.rows.map((d) => (
                <li key={d.chapterId} className="extRow">
                  {d.status === "done" ? <a href={readHref(mangaId, d.chapterId)}>{label(d)}</a> : <span>{label(d)}</span>}
                  {d.status === "downloading" ? (
                    <ProgressBar progress={d.progress} />
                  ) : (
                    <span className="muted">{stateText(d)}</span>
                  )}
                  {(d.status === "failed" || resting(d)) && (
                    <button type="button" className="linkish" onClick={() => act(() => retryDownload(d.chapterId), `Trying ${label(d)} again.`)} aria-label={`Retry ${label(d)}`}>
                      Retry
                    </button>
                  )}
                  {d.status !== "downloading" && (
                    <button type="button" className="linkish" onClick={() => act(() => removeDownload(d.chapterId), d.status === "done" ? `Removed ${label(d)} from the NAS.` : `Cleared ${label(d)}.`)} aria-label={`Remove ${label(d)}`}>
                      {d.status === "done" ? "Remove" : "Clear"}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

const chLabel = (q: { chapterNumber: number | null; chapterName: string | null }) =>
  q.chapterNumber !== null && q.chapterNumber >= 0 ? `Ch. ${Number.isInteger(q.chapterNumber) ? q.chapterNumber : q.chapterNumber.toFixed(1)}` : q.chapterName ?? "A chapter";

function timeLeft(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return "Less than a minute left";
  if (min < 60) return `About ${min} minute${min === 1 ? "" : "s"} left`;
  const h = Math.floor(min / 60);
  return `About ${h} h ${min % 60} min left`;
}

/** The NAS queue at a glance while it works: this run's overall bar, the chapter downloading now, what's next. */
function QueueCard({ q, onClear }: { q: QueueOverview; onClear: () => void }) {
  const [showAll, setShowAll] = useState(false);
  const p = q.current?.progress;
  // The chapter in progress counts by its pages, so the overall bar moves between chapters too.
  const part = p?.total ? p.done / p.total : 0;
  const pct = q.total > 0 ? Math.round(((q.done + q.failed + part) / q.total) * 100) : 0;
  const waiting = showAll ? q.waiting : q.waiting.slice(0, 4);
  const hidden = q.waitingCount - waiting.length;
  return (
    <section className="queueCard" aria-label="Download queue">
      <div className="card queueSummary">
        <div className="queueHead">
          <span className="queueBig">{q.done + q.failed} of {q.total}</span>
          <span className="muted small">chapters</span>
          <span className="queueTag">Working</span>
        </div>
        <div className="dlProgressBar queueBar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Overall progress">
          <i style={{ width: `${pct}%` }} />
        </div>
        <p className="muted small">{q.etaMs !== null ? timeLeft(q.etaMs) : "Time left shows once the first chapter is done"}</p>
        <div className="queueStats">
          <div><b>{q.waitingCount}</b><span className="muted small">Waiting</span></div>
          <div><b>{q.series}</b><span className="muted small">Series</span></div>
          <div className={q.failed > 0 ? "bad" : ""}><b>{q.failed}</b><span className="muted small">Failed</span></div>
        </div>
      </div>
      {q.current && (
        <div className="card queueNow">
          {q.current.mangaId !== null && <img src={thumbnailUrl(q.current.mangaId, "small")} alt="" width={32} height={46} />}
          <div className="queueNowInfo">
            <strong className="clamp1">{q.current.mangaTitle ? tidyTitle(q.current.mangaTitle) : "18+ series"}</strong>
            <ProgressBar label={chLabel(q.current)} progress={q.current.progress} />
          </div>
        </div>
      )}
      {q.waitingCount > 0 && (
        <>
          <div className="queueNextHead">
            <h3>Up next</h3>
            <button type="button" className="linkish" onClick={onClear}>Clear waiting</button>
          </div>
          <ol className="extList queueList">
            {waiting.map((w, i) => (
              <li key={w.chapterId} className="extRow">
                <span className="queueNum muted small">{i + 1}</span>
                <img src={thumbnailUrl(w.mangaId, "small")} alt="" width={26} height={38} loading="lazy" />
                <span className="queueItem">
                  <a href={seriesHref(w.mangaId)} className="clamp1">{tidyTitle(w.mangaTitle)}</a>
                  <span className="muted small">{chLabel(w)}</span>
                </span>
              </li>
            ))}
            {hidden > 0 && (
              <li className="extRow">
                <button type="button" className="linkish" onClick={() => setShowAll(true)} disabled={showAll}>
                  {showAll ? `+ ${hidden} more not listed` : `+ ${hidden} more`}
                </button>
              </li>
            )}
          </ol>
        </>
      )}
    </section>
  );
}

/** Chapters saved in this browser for reading with no connection at all. */
function OnThisDevice({ adultOn }: { adultOn: boolean }) {
  // Saved 18+ chapters (and older saves not yet known to be safe) stay out of the list while 18+ mode is off.
  const items = useOfflineChapters()?.filter((c) => adultOn || c.adult === false) ?? null;
  const [autoRemove, setAuto] = useState(autoRemoveOn());
  const waiting = pendingCount();
  // The count changes with every save and removal, which is when the sizes do.
  const space = useSpace(items?.length);
  if (!offlineSupported()) {
    return (
      <section className="card">
        <h3>On this device</h3>
        <p className="muted small">
          Saving chapters on this phone or tablet for reading offline needs Sapphire to be opened over https. Browsers
          don't allow it on a plain http address. Tailscale can give Sapphire an https address; see the README section on HTTPS.
        </p>
      </section>
    );
  }
  return (
    <section className="card">
      <h3>On this device</h3>
      {space && (
        <p className="muted small">
          Sapphire is using about {size(space.used)} on this device, with about {size(space.free)} still available.
        </p>
      )}
      {space?.low && (
        <p className="bad small" role="status">
          Space is running low. Remove some saved chapters, or free up space on this device.
        </p>
      )}
      {items === null ? null : items.length === 0 ? (
        <p className="muted small">Nothing yet. On a series page, use "Save next 5 to phone" or tick chapters and choose Save to phone; while reading, the phone button in the top bar saves that chapter.</p>
      ) : (
        <ul className="extList">
          {items.map((c) => (
            <li key={c.chapterId} className="extRow">
              <a href={readHref(c.mangaId, c.chapterId)}>{c.series} · {c.chapter}</a>
              <span className="muted">{c.pages} pages</span>
              <button type="button" className="linkish" onClick={() => removeOffline(c.chapterId)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <label className="settingRow">
        <span>
          <strong>Remove from this device after reading</strong>
          <span className="muted small">Once you finish a chapter and go on to the next, its copy on this phone is removed to save space.</span>
        </span>
        <input type="checkbox" checked={autoRemove} onChange={(e) => { setAutoRemove(e.target.checked); setAuto(e.target.checked); }} />
      </label>
      {waiting > 0 && <p className="muted small">{waiting} reading update{waiting === 1 ? "" : "s"} made offline will be sent to the NAS when it can be reached.</p>}
    </section>
  );
}
