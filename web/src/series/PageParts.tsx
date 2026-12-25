import { createPortal } from "react-dom";
import { SwitchSource } from "../SwitchSource";
import { type Alternative, type ChapterInfo, type SeriesData, thumbnailUrl } from "../api";
import { goBack, readHref } from "../route";
import { tidyTitle } from "../titles";
import { chapterLabel, People } from "./parts";

/** Phones: the bar pinned to the top once the title and Read button have scrolled away. */
export function PinBar({ mangaId, data, pinned, caughtUp, offline, next, resume }: {
  mangaId: number;
  data: SeriesData;
  pinned: boolean;
  caughtUp: boolean;
  offline: boolean;
  next: ChapterInfo | undefined;
  resume: ChapterInfo | undefined;
}) {
  return createPortal(
    <div className={`pinBar ${pinned ? "show" : ""}`} aria-hidden={!pinned}>
      <button type="button" className="pinBack" aria-label="Back" tabIndex={pinned ? 0 : -1} onClick={() => goBack()}>←</button>
      <img src={thumbnailUrl(mangaId, "small")} alt="" width={32} height={48} />
      <span className="pinTitle">{tidyTitle(data.manga.title)}</span>
      {data.chapters.length > 0 &&
        (caughtUp ? (
          <span className="button small caughtUp">{offline ? "All read ✓" : "Caught up ✓"}</span>
        ) : (
          <a className="button small" tabIndex={pinned ? 0 : -1} href={readHref(mangaId, (next ?? resume ?? data.chapters[0]).id)}>
            {resume ? "Continue" : "Start reading"}
          </a>
        ))}
    </div>,
    document.body,
  );
}

/** The page when the series couldn't be loaded. */
export function LoadError({ mangaId, error, errorDetail, offline, others, onRetry, onSwitched }: {
  mangaId: number;
  error: string;
  errorDetail: string | null;
  offline: boolean;
  others: Alternative[] | null;
  onRetry: () => void;
  onSwitched: () => void;
}) {
  if (error === "18+ mode is locked.") {
    return (
      <div className="loadError">
        <p className="bad"><strong>18+ mode is locked.</strong></p>
        <p className="muted small">Turn it on from the menu to open this series.</p>
        <div className="actions">
          <button type="button" className="button small secondary" onClick={() => goBack()}>Go back</button>
        </div>
      </div>
    );
  }
  return (
    <div className="loadError">
      <p className="bad"><strong>{error}</strong></p>
      {errorDetail && <p className="muted small">The source said: {errorDetail}</p>}
      <p className="muted small">
        This is usually the site being slow, blocking the NAS for a moment, or the series having been removed there. A search can still list a series the site no longer serves.
      </p>
      <div className="actions">
        <button type="button" className="button small" onClick={() => onRetry()}>Try again</button>
        {!offline && <SwitchSource mangaId={mangaId} others={others} onSwitched={onSwitched} />}
        <button type="button" className="button small secondary" onClick={() => goBack()}>Go back</button>
      </div>
    </div>
  );
}

/** The box under the cover: the numbers, then status, year, source, people and newest chapter. */
export function SideFacts({ data, counts, status, year, author, artist, single }: {
  data: SeriesData;
  counts: { label: string; value: string }[];
  status: string;
  year: string | undefined;
  author: string | null | undefined;
  artist: string | null | undefined;
  single: boolean;
}) {
  return (
    <>
      <ul className="statGrid" style={{ gridTemplateColumns: `repeat(${counts.length}, 1fr)` }}>
        {counts.map((st) => (
          <li key={st.label}>
            <strong>{st.value}</strong>
            <span>{st.label}</span>
          </li>
        ))}
      </ul>
      <dl className="infoList">
        <div><dt>Status</dt><dd>{status}</dd></div>
        {year && <div><dt>Year</dt><dd>{year}</dd></div>}
        {data.manga.sourceName && (
          <div>
            <dt>Source</dt>
            <dd>
              {data.manga.url ? (
                <a className="sourceLink" href={data.manga.url} target="_blank" rel="noreferrer" title={`Open this series on ${data.manga.sourceName}`}>{data.manga.sourceName} <span aria-hidden="true">↗</span></a>
              ) : data.manga.sourceName}
            </dd>
          </div>
        )}
        {author && <div><dt>Author</dt><dd><People names={author} /></dd></div>}
        {artist && artist !== author && <div><dt>Artist</dt><dd><People names={artist} /></dd></div>}
        {!single && data.latest.latestNumber !== null && (
          <div><dt>Latest</dt><dd>{chapterLabel({ name: "", chapterNumber: data.latest.latestNumber })}</dd></div>
        )}
      </dl>
    </>
  );
}
