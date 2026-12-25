import { useEffect, useRef, useState } from "react";
import { Loading } from "../Loading";
import { type ChapterInfo, chapterPages } from "../api";
import { type PageProgress } from "../progress";
import { readHref } from "../route";

const PREVIEW_PAGES = 12;

/**
 * A series with a single chapter (one-shots, galleries) doesn't need a chapter list: show its
 * pages instead, with read and download controls. Tapping a page opens the reader there.
 */
export function OneChapter({ mangaId, chapter, read, state, onMark, onDownload, onPages, leftRef }: {
  mangaId: number;
  chapter: ChapterInfo;
  read: boolean;
  state?: { status: string; error: string | null };
  onMark: (read: boolean) => void;
  onDownload: () => void;
  onPages: (count: number | null) => void;
  leftRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [pages, setPages] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setPages(null);
    setFailed(false);
    onPages(null);
    chapterPages(mangaId, chapter.id).then(
      (r) => { if (!cancelled) { setPages(r.pages); onPages(r.pages.length); } },
      () => { if (!cancelled) { setFailed(true); onPages(-1); } },
    );
    return () => void (cancelled = true);
  }, [chapter.id]);
  // Show as many whole rows as fill the space: down to the bottom of the left column on wide
  // screens, about a screen's worth on phones. At least two rows.
  const gridRef = useRef<HTMLUListElement>(null);
  const [fit, setFit] = useState(PREVIEW_PAGES);
  const hasPages = pages !== null;
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const wide = window.matchMedia("(min-width: 901px)");
    const measure = () => {
      const tracks = getComputedStyle(grid).gridTemplateColumns.split(" ").filter((t) => t && t !== "0px");
      const cols = Math.max(1, tracks.length);
      const gap = parseFloat(getComputedStyle(grid).rowGap) || 10;
      const rowH = (parseFloat(tracks[0]) || 110) * 1.5 + gap;
      const left = leftRef.current;
      const avail = wide.matches && left
        ? left.getBoundingClientRect().bottom - grid.getBoundingClientRect().top
        : window.innerHeight * 0.75;
      const rows = Math.max(2, Math.floor((avail + gap) / rowH));
      setFit(rows * cols);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(grid);
    if (leftRef.current) ro.observe(leftRef.current);
    wide.addEventListener("change", measure);
    return () => {
      ro.disconnect();
      wide.removeEventListener("change", measure);
    };
  }, [hasPages, leftRef]);
  const shown = pages ? (all ? pages : pages.slice(0, fit)) : [];
  return (
    <div className="card oneChapter">
      <div className="chapterHead">
        <h3>
          Pages {pages && <span className="muted small">{pages.length}</span>}
        </h3>
        <div className="chapterTools">
          <button type="button" className="linkish" onClick={() => onMark(!read)}>{read ? "Mark unread" : "Mark read"}</button>
          <DownloadButton state={state} onDownload={onDownload} />
        </div>
      </div>
      {failed && <p className="muted small">Couldn't load a preview of the pages. You can still open it to read.</p>}
      {!pages && !failed && <Loading label="Loading pages…" size="sm" />}
      {pages && (
        <ul className="pageThumbs" ref={gridRef}>
          {shown.map((src, i) => (
            <li key={src}>
              <a href={readHref(mangaId, chapter.id, i)} aria-label={`Open page ${i + 1}`}>
                <img src={src} alt="" loading="lazy" decoding="async" />
                <span>{i + 1}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {pages && pages.length > fit && (
        <button type="button" className="linkish" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${pages.length} pages`}
        </button>
      )}
    </div>
  );
}

export function DownloadButton({ state, onDownload }: { state?: { status: string; error: string | null; progress?: PageProgress | null }; onDownload: () => void }) {
  if (state?.status === "done") return <span className="dlState done" title="Saved on the NAS. Remove it from the Downloads page.">✓</span>;
  if (state?.status === "downloading" && state.progress?.total) {
    const p = state.progress;
    return <span className="dlState count" title={`Downloading: ${p.done} of ${p.total} pages saved`}>{Math.round((p.done / p.total!) * 100)}%</span>;
  }
  if (state?.status === "queued" || state?.status === "downloading") {
    return <span className="dlState" title={state.status === "queued" ? "Waiting to download" : "Downloading"}>…</span>;
  }
  return (
    <button type="button" className="dlBtn" onClick={onDownload} title={state?.status === "failed" ? `Failed: ${state.error ?? "try again"}. Tap to retry.` : "Download this chapter to the NAS"} aria-label="Download chapter">
      {state?.status === "failed" ? "⚠" : "⬇"}
    </button>
  );
}
