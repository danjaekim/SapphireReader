import { createPortal } from "react-dom";
import { type FormEvent, useEffect, useState } from "react";
import { type BakaHit, type BakaInfo, searchMangaBaka } from "../api";
import { useDialog } from "../useDialog";

export const WEIGHT_LABEL: Record<string, string> = { core: "core to the story", defining: "defining", recurrent: "recurring", incidental: "incidental", unweighted: "unrated" };

/** Pick which MangaBaka entry a series is, say it isn't there, or go back to automatic. */
export function BakaSheet({ title, current, onPick, onAuto, onClose }: { title: string; current: BakaInfo | null; onPick: (id: number | null) => void; onAuto: () => void; onClose: () => void }) {
  const dialog = useDialog(onClose);
  const [q, setQ] = useState(title);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<BakaHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);
  const run = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!q.trim()) return;
    setBusy(true);
    setError(null);
    try {
      setFound((await searchMangaBaka(q.trim())).hits);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed.");
    } finally {
      setBusy(false);
    }
  };
  const manual = current?.match?.manual || current?.status === "none-manual";
  // On the body, so it covers the phone's tab bar (the series page is its own layer below it).
  return createPortal(
    <div className="sheetBackdrop" onClick={onClose}>
      <div ref={dialog} className="sheet tall filterSheet mergeSheet" role="dialog" aria-modal="true" aria-label="MangaBaka entry" onClick={(e) => e.stopPropagation()}>
        <div className="sheetHandle" aria-hidden="true" />
        <header className="filterSheetHead">
          <h3>MangaBaka entry</h3>
          <button type="button" className="iconBtn" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <p className="muted small">
          {current?.match ? <>Now: <a href={current.match.url} target="_blank" rel="noreferrer">{current.match.title}</a>{current.match.manual ? " (picked by you)" : " (found automatically)"}. </> : null}
          Search by name, or paste its MangaBaka address or number.
        </p>
        <form className="mergeFind" onSubmit={run}>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, address or number" aria-label="MangaBaka name, address or number" data-autofocus />
          <button type="submit" className="button small" disabled={busy || !q.trim()}>{busy ? "Searching…" : "Search"}</button>
        </form>
        <div className="filterSheetBody">
          {error && <p className="bad small">{error}</p>}
          {found && found.length === 0 && <p className="muted">Nothing found.</p>}
          {found && found.length > 0 && (
            <ul className="mergeList">
              {found.map((h) => (
                <li key={h.id}>
                  <span className="mergeInfo">
                    <strong>{h.title}</strong>
                    <span className="muted small">{[h.type, h.year, ...h.titles.filter((t) => t !== h.title).slice(0, 2)].filter(Boolean).join(" · ")}</span>
                    <a className="small" href={h.url} target="_blank" rel="noreferrer">Open on MangaBaka</a>
                  </span>
                  <button type="button" className="button small secondary" onClick={() => onPick(h.id)} disabled={current?.match?.id === h.id}>{current?.match?.id === h.id ? "Current" : "Use"}</button>
                </li>
              ))}
            </ul>
          )}
          <div className="sheetActions">
            {current?.status !== "none-manual" && <button type="button" className="button small secondary" onClick={() => onPick(null)}>It isn't on MangaBaka</button>}
            {manual && <button type="button" className="button small secondary" onClick={onAuto}>Find it automatically</button>}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
