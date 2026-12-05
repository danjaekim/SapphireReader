import { useEffect, useState } from "react";

/** Page progress of one chapter being saved (on the NAS or on this device). */
export interface PageProgress {
  done: number;
  /** null until the source has handed over the page list. */
  total: number | null;
  /** When a page last arrived (or the chapter started). */
  lastAt: string;
}

/** Nothing new for this long reads as stuck rather than slow. */
const STALL_MS = 30_000;

/** Re-renders every few seconds, so "no progress for a while" appears without new data arriving. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}

export const pagesText = (p: PageProgress | null | undefined) =>
  !p || p.total === null ? "Getting the page list…" : `Page ${Math.min(p.done + 1, p.total)} of ${p.total}`;

/**
 * A thin bar with what's happening: the source handing over the page list, then pages saved. Says so
 * when nothing has moved for 30 s, so a stuck download can be told from a slow one.
 */
export function ProgressBar({ label, progress, className = "" }: { label?: string; progress: PageProgress | null | undefined; className?: string }) {
  const now = useNow(true);
  const stalled = !!progress && now - Date.parse(progress.lastAt) > STALL_MS;
  const pct = progress?.total ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <div className={`dlProgress ${className}`} role="status">
      <div className="dlProgressText small">
        <span>{label ? `${label}: ` : ""}{pagesText(progress)}</span>
        {stalled && <span className="bad"> · No progress for a while; the source may be stuck.</span>}
      </div>
      <div
        className={`dlProgressBar ${progress?.total == null ? "waiting" : ""}`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress?.total ? pct : undefined}
      >
        <i style={{ width: progress?.total ? `${pct}%` : undefined }} />
      </div>
    </div>
  );
}
