import { createPortal } from "react-dom";
import { type FormEvent, useEffect, useState } from "react";
import { search as searchSources, series, type SeriesGroup, thumbnailUrl } from "../api";
import { tidyTitle } from "../titles";
import { useDialog } from "../useDialog";

/** A title as the server compares them: no case, accents or punctuation. */
const looseKey = (t: string) => t.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Find the other listing of this series (by any words in its name) and merge it in. */
export function MergeSheet({ title, selfIds, selfTitles, onPick, onClose }: { title: string; selfIds: number[]; selfTitles: string[]; onPick: (title: string, mangaId: number) => void; onClose: () => void }) {
  const dialog = useDialog(onClose);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<SeriesGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);
  const run = async (e: FormEvent) => {
    e.preventDefault();
    if (q.trim().length < 2 && !/^\d+$/.test(q.trim())) return;
    setBusy(true);
    setError(null);
    try {
      // A series number (or a pasted /series/1234 address) finds that exact listing.
      const idMatch = q.trim().match(/^(?:.*\/series\/)?(\d+)\/?$/);
      if (idMatch) {
        const id = Number(idMatch[1]);
        if (selfIds.includes(id)) {
          setFound([]);
          setError("That's this series, or one already merged with it.");
          return;
        }
        const d = await series(id).catch(() => null);
        if (!d) {
          setFound([]);
          setError(`No series found with number ${id}.`);
          return;
        }
        const raw = d.sourceTitle ?? d.manga.title;
        setFound([{ key: `id-${id}`, title: raw, hits: [{ mangaId: id, sourceId: String(d.manga.sourceId ?? ""), sourceName: d.manga.sourceName ?? "Source", title: raw, thumbnailUrl: null }] }]);
        return;
      }
      const r = await searchSources(q.trim());
      // Leave out this series itself and everything already merged with it (including its other sources).
      const ids = new Set(selfIds);
      const names = new Set(selfTitles.map(looseKey));
      setFound(r.groups.filter((g) => !g.hits.some((h) => ids.has(h.mangaId)) && !names.has(looseKey(g.title)) && !g.hits.some((h) => names.has(looseKey(h.title)))));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed.");
    } finally {
      setBusy(false);
    }
  };
  // On the body, so it covers the phone's tab bar (the series page is its own layer below it).
  return createPortal(
    <div className="sheetBackdrop" onClick={onClose}>
      <div ref={dialog} className="sheet tall filterSheet mergeSheet" role="dialog" aria-modal="true" aria-label="Merge with another listing" onClick={(e) => e.stopPropagation()}>
        <div className="sheetHandle" aria-hidden="true" />
        <header className="filterSheetHead">
          <h3>Merge with another listing</h3>
          <button type="button" className="iconBtn" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <p className="muted small">
          Find how another source names <strong>{tidyTitle(title)}</strong>, by name or by the number in its address (/series/1234). Once merged, both show up as one series with all their sources, and your reading carries across.
        </p>
        <form className="mergeFind" onSubmit={run}>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="The other name, or its series number" aria-label="The other name or series number" data-autofocus />
          <button type="submit" className="button small" disabled={busy || (q.trim().length < 2 && !/^\d+$/.test(q.trim()))}>{busy ? "Searching…" : "Search"}</button>
        </form>
        <div className="filterSheetBody">
          {error && <p className="bad small">{error}</p>}
          {found && found.length === 0 && <p className="muted">Nothing found under that name.</p>}
          {found && found.length > 0 && (
            <ul className="mergeList">
              {found.map((g) => (
                <li key={g.key}>
                  <img src={thumbnailUrl(g.cover ?? g.hits[0].mangaId, "small")} alt="" loading="lazy" width={40} height={58} />
                  <span className="mergeInfo">
                    <strong>{tidyTitle(g.title)}</strong>
                    <span className="muted small">{[...new Set(g.hits.map((h) => h.sourceName))].join(", ")}</span>
                  </span>
                  <button type="button" className="button small secondary" onClick={() => onPick(g.hits[0].title, g.hits[0].mangaId)}>Merge</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
