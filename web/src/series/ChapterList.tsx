import { type RefObject } from "react";
import { SwitchSource } from "../SwitchSource";
import { type Alternative, type ChapterInfo, type SeriesData } from "../api";
import { PhoneIcon } from "../icons";
import { offlineSupported, removeOffline } from "../offline";
import { type PageProgress, ProgressBar } from "../progress";
import { pageHref, readHref } from "../route";
import { useSeriesDownloads } from "../useDownloads";
import { chapterDate, chapterName } from "../util";
import { type Block } from "../windowing";
import { DownloadButton } from "./OneChapter";
import { chapterLabel, ChapterSkeleton } from "./parts";

type Toggle = (change: (on: boolean) => boolean) => void;

type Downloads = ReturnType<typeof useSeriesDownloads>;
type DownloadState = Downloads["states"][number];
/** After marking one chapter read: the unread ones before it, offered too. */
export interface MarkOffer { label: string; ids: number[] }
/** A running "save to phone". */
export interface PhoneSaving { done: number; total: number; page: PageProgress | null }

/** The Chapters card: tools, download buttons, notices and the list itself. The page owns all of its state. */
export function ChapterList({
  mangaId, data, others, offline, listRef, listMax, rows, listed, unread, skipped, readIds, onDevice, selected,
  setSelected, picked, allPicked, pick, clearPicks, newestFirst, setNewestFirst, jump, setJump, refreshing,
  staleNote, onRetry, copyChoices, copyShown, pickCopy, mark, offer, setOffer, states, download, toDownload,
  working, current, cancelling, cancelDownloads, nextForPhone, phoneSaving, phoneLabel, saveToPhone, onSwitched,
}: {
  mangaId: number;
  data: SeriesData;
  others: Alternative[] | null;
  offline: boolean;
  listRef: RefObject<HTMLUListElement>;
  /** On wide screens the list scrolls within this height. */
  listMax: number | null;
  /** The rows drawn (`useWindowedRows`), out of `listed`: the chapters after sorting and "Find chapter". */
  rows: Block[];
  listed: ChapterInfo[];
  unread: ChapterInfo[];
  /** Earlier chapters not marked read. */
  skipped: number;
  readIds: Set<number>;
  /** Chapters saved on this device. */
  onDevice: Set<number>;
  /** Ticked chapters. */
  selected: Set<number>;
  setSelected: (ids: Set<number>) => void;
  picked: ChapterInfo[];
  allPicked: boolean;
  pick: (c: ChapterInfo, range: boolean) => void;
  clearPicks: () => void;
  newestFirst: boolean;
  setNewestFirst: Toggle;
  jump: string;
  setJump: (text: string) => void;
  refreshing: boolean;
  staleNote: string | null;
  onRetry: () => void;
  /** Copies of the same chapter (official and not) to choose from, and the one showing. */
  copyChoices: { key: string; label: string }[];
  copyShown: string | null;
  pickCopy: (key: string) => Promise<void>;
  mark: (ids: number[], read: boolean) => Promise<void>;
  offer: MarkOffer | null;
  setOffer: (offer: MarkOffer | null) => void;
  states: Downloads["states"];
  download: Downloads["download"];
  toDownload: ChapterInfo[];
  /** NAS downloads queued or running, and the one running now. */
  working: number;
  current: { state: DownloadState; chapter: ChapterInfo | undefined } | null;
  cancelling: boolean;
  cancelDownloads: () => Promise<void>;
  nextForPhone: ChapterInfo[];
  phoneSaving: PhoneSaving | null;
  phoneLabel: string | null;
  saveToPhone: (ids: number[]) => Promise<void>;
  onSwitched: () => void;
}) {
  return (
    <div className="seriesChapters">
      <div className="chapterHead">
        <h3>
          {offline ? "On this device" : "Chapters"}{" "}
          {data.chapters.length > 0 && (
            <span className="muted small">
              {unread.length} unread of {data.chapters.length}
            </span>
          )}
        </h3>
        <div className="chapterTools">
          {data.chapters.length > 30 && (
            <input
              type="search"
              inputMode="decimal"
              className="jump"
              placeholder="Find chapter"
              value={jump}
              onChange={(e) => setJump(e.target.value)}
              aria-label="Find a chapter by number or name"
            />
          )}
          <button
            type="button"
            className="sortPill"
            onClick={() => setNewestFirst((v) => !v)}
            aria-label={`Sorted ${newestFirst ? "newest" : "oldest"} first. Tap to reverse.`}
          >
            {/* Arrow points down for newest first (latest at the top, going back), up for oldest first. */}
            <svg className="sortIcon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {newestFirst ? <path d="M8 3v10M4 9l4 4 4-4" /> : <path d="M8 13V3M4 7l4-4 4 4" />}
            </svg>
            {/* Both labels share the cell, so the button is as wide as the longer one whichever shows. */}
            <span className="sortLabel">
              <span className={newestFirst ? "" : "off"}>Newest first</span>
              <span className={newestFirst ? "off" : ""}>Oldest first</span>
            </span>
          </button>
        </div>
      </div>
      {refreshing && !offline && (
        <p className="checkingSource muted small" role="status">
          <span className="miniSpin" aria-hidden="true" />
          <span>Checking {data.manga.sourceName ?? "the source"} for new chapters…</span>
        </p>
      )}
      {skipped > 0 && !offline && (
        <p className="muted small skippedNote">{skipped} earlier chapter{skipped === 1 ? " isn't" : "s aren't"} marked read.</p>
      )}
      {copyChoices.length > 0 && !offline && (
        <div className="chips copyChips" role="radiogroup" aria-label="Which copy of each chapter to show">
          <span className="muted small">Copies:</span>
          {[...copyChoices, { key: "all", label: "All copies" }].map((g) => (
            <button
              key={g.key}
              type="button"
              role="radio"
              aria-checked={copyShown === g.key}
              className={`chip small ${copyShown === g.key ? "on" : ""}`}
              onClick={() => void pickCopy(g.key)}
              title={g.key === "all" ? "Show every copy of each chapter" : `One copy per chapter, ${g.label} first`}
            >
              {g.label}
            </button>
          ))}
        </div>
      )}
      {selected.size > 0 ? (
        <div className="selBar" role="toolbar" aria-label="Selected chapters">
          <strong>{selected.size} selected</strong>
          {!allPicked && (
            <button type="button" className="linkish" onClick={() => setSelected(new Set([...selected, ...listed.map((c) => c.id)]))}>
              Select all {listed.length}
            </button>
          )}
          <span className="selActions">
            <button type="button" className="button small" onClick={() => { void mark([...selected], true); clearPicks(); }}>Mark read</button>
            <button type="button" className="button small secondary" onClick={() => { void mark([...selected], false); clearPicks(); }}>Mark unread</button>
            <button
              type="button"
              className="button small secondary"
              disabled={picked.every((c) => states[c.id] && states[c.id].status !== "failed")}
              onClick={() => { download(data.manga, picked.filter((c) => !states[c.id] || states[c.id].status === "failed")); clearPicks(); }}
            >
              Download
            </button>
            {offlineSupported() && (
              <button
                type="button"
                className="button small secondary"
                disabled={!!phoneSaving || picked.every((c) => onDevice.has(c.id))}
                onClick={() => { void saveToPhone(picked.filter((c) => !onDevice.has(c.id)).map((c) => c.id)); clearPicks(); }}
              >
                {phoneLabel ?? "Save to phone"}
              </button>
            )}
            <button type="button" className="iconBtn selClose" aria-label="Clear selection" title="Clear selection (Esc)" onClick={clearPicks}>✕</button>
          </span>
        </div>
      ) : offline ? (
        <p className="muted small offlineNote">
          Only the chapters saved on this device are listed. Your place is kept here and sent to the NAS when it's back.{" "}
          <a href={pageHref("library")}>See everything saved on this device</a>
        </p>
      ) : (
        <div className="actions dlActions">
          <button
            type="button"
            className="button small secondary"
            disabled={toDownload.length === 0}
            onClick={() => download(data.manga, toDownload)}
          >
            Download unread{toDownload.length ? ` (${toDownload.length})` : ""}
          </button>
          {offlineSupported() && (
            <button type="button" className="button small secondary" disabled={!!phoneSaving || nextForPhone.length === 0} onClick={() => void saveToPhone(nextForPhone.map((c) => c.id))}>
              {phoneLabel ?? (
                <>
                  <PhoneIcon /> Save next {nextForPhone.length || 5} to phone
                </>
              )}
            </button>
          )}
          {data.chapters.length > 1 && <span className="muted small selHint">Tick chapters to act on several at once; shift-click selects a range.</span>}
        </div>
      )}
      {working > 0 && !offline && (
        <div className="seriesDlRow">
          {current ? (
            <ProgressBar
              label={`To the NAS: ${current.chapter ? chapterLabel(current.chapter) : "a chapter"}${working > 1 ? ` (${working - 1} more waiting)` : ""}`}
              progress={current.state.progress}
            />
          ) : (
            <span className="muted small">{working} chapter{working === 1 ? "" : "s"} waiting to download to the NAS</span>
          )}
          <button type="button" className="button small secondary" disabled={cancelling} onClick={() => void cancelDownloads()}>
            Cancel{working > 1 ? " all" : ""}
          </button>
        </div>
      )}
      {phoneSaving && (
        <ProgressBar
          className="seriesDlProgress"
          label={`To this device: chapter ${Math.min(phoneSaving.done + 1, phoneSaving.total)} of ${phoneSaving.total}`}
          progress={phoneSaving.page}
        />
      )}
      {offer && (
        <div className="offer">
          <span>Also mark the {offer.ids.length} unread chapter{offer.ids.length === 1 ? "" : "s"} before {offer.label} as read?</span>
          <button type="button" className="button small" onClick={() => { void mark(offer.ids, true); setOffer(null); }}>Mark read</button>
          <button type="button" className="linkish" onClick={() => setOffer(null)}>No thanks</button>
        </div>
      )}
      {staleNote && !offline && (
        <div className="staleBox">
          <p className="muted small staleNote">{staleNote}</p>
          <div className="staleActions">
            <button type="button" className="button small secondary" onClick={() => onRetry()}>Try again</button>
            <SwitchSource mangaId={mangaId} others={others} onSwitched={onSwitched} />
          </div>
        </div>
      )}
      {data.chapters.length === 0 && refreshing && <ChapterSkeleton rows={8} />}
      <ul ref={listRef} className={`chapters ${selected.size > 0 ? "picking" : ""} ${offline ? "noPick" : ""}`} style={listMax ? { maxHeight: listMax } : undefined}>
        {rows.flatMap((b) => b.gap !== undefined ? [<li key={`gap${b.start}`} className="chGap" aria-hidden="true" style={{ height: b.gap }} />] : listed.slice(b.start, b.end).map((c, n) => {
          const on = selected.has(c.id);
          return (
            <li key={c.id} data-row={b.start + n} aria-setsize={listed.length} aria-posinset={b.start + n + 1} className={`${readIds.has(c.id) ? "read" : ""} ${on ? "picked" : ""}`}>
              {!offline && (
              <button
                type="button"
                className="pick"
                role="checkbox"
                aria-checked={on}
                aria-label={`Select ${chapterLabel(c)}`}
                onClick={(e) => pick(c, e.shiftKey)}
              >
                <span aria-hidden="true">{on ? "✓" : ""}</span>
              </button>
              )}
              <a
                href={readHref(mangaId, c.id)}
                onClick={(e) => {
                  // While picking (or with shift), a click selects instead of opening.
                  if (selected.size > 0 || e.shiftKey) {
                    e.preventDefault();
                    pick(c, e.shiftKey);
                  }
                }}
              >
                <span className={c.chapterNumber >= 0 ? "chNum" : undefined}>{chapterLabel(c)}</span>
                {c.name && c.chapterNumber >= 0 && c.name !== chapterLabel(c) && <span className="muted chName" title={c.name}> {chapterName(c.name, c.chapterNumber)}</span>}
                {onDevice.has(c.id) && !offline && <span className="chOffline" title="Saved on this device" aria-label="Saved on this device"> <PhoneIcon /></span>}
                <span className="muted date" title={c.uploadDate ? new Date(c.uploadDate).toLocaleDateString() : undefined}>{chapterDate(c.uploadDate)}</span>
              </a>
              {offline ? (
                <button type="button" className="dlBtn" title="Remove from this device" aria-label="Remove from this device" onClick={() => void removeOffline(c.id)}>✕</button>
              ) : (
              <>
              <button
                type="button"
                className="dlBtn"
                title={readIds.has(c.id) ? "Mark as unread" : "Mark as read"}
                aria-label={readIds.has(c.id) ? "Mark as unread" : "Mark as read"}
                onClick={() => {
                  const read = !readIds.has(c.id);
                  void mark([c.id], read);
                  const earlier = data.chapters.slice(0, data.chapters.indexOf(c)).filter((x) => !readIds.has(x.id)).map((x) => x.id);
                  setOffer(read && earlier.length > 0 ? { label: chapterLabel(c), ids: earlier } : null);
                }}
              >
                {readIds.has(c.id) ? "◉" : "○"}
              </button>
              <DownloadButton state={readIds.has(c.id) && states[c.id]?.status === "failed" ? undefined : states[c.id]} onDownload={() => download(data.manga, [c])} />
              </>
              )}
            </li>
          );
        }))}
      </ul>
    </div>
  );
}
