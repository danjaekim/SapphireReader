import { createPortal } from "react-dom";
import { type BakaInfo, type Collection, type MergedName, type SeriesData } from "../api";
import { tidyTitle } from "../titles";
import { VersionChip } from "./versions";

/** The less-used controls (18+, version, merges, MangaBaka match). The page owns the state and `dialog` (`useDialog`). */
export function ManageSheet({ mangaId, data, baka, dialog, onAdultMark, onVersions, onUnmerge, onDisplay, onMerge, collection, onCollection, onMatch, onClose }: {
  mangaId: number;
  data: SeriesData;
  baka: BakaInfo | null;
  dialog: (node: HTMLElement | null) => void;
  onAdultMark: (mark: boolean | null) => void;
  onVersions: () => Promise<void>;
  onUnmerge: (m: MergedName) => void;
  onDisplay: () => void;
  onMerge: () => void;
  collection: Collection | null;
  /** Opens the collection to edit (starting one if there is none); null where collections don't apply. */
  onCollection: (() => void) | null;
  onMatch: () => void;
  onClose: () => void;
}) {
  // On the body, so it covers the phone's tab bar (the series page is its own layer below it).
  return createPortal(
    <div className="sheetBackdrop" onClick={onClose}>
      <div ref={dialog} className="sheet tall filterSheet manageSheet" role="dialog" aria-modal="true" aria-label="Manage series" onClick={(e) => e.stopPropagation()}>
        <div className="sheetHandle" aria-hidden="true" />
        <header className="filterSheetHead">
          <h3>Manage series</h3>
          <button type="button" className="iconBtn" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <div className="filterSheetBody manageBody">
          <section>
            <h4>18+</h4>
            <p className="muted small">
              {data.markedAdult ? "You marked this 18+." : data.markedSafe ? "You marked this not 18+." : data.adultSource ? "18+ because its source is." : "Not 18+."}
            </p>
            {data.adultSource === true ? (
              <button type="button" className="button small secondary" onClick={() => onAdultMark(data.markedSafe ? null : false)}>
                {data.markedSafe ? "Undo: follow the source again" : "Mark as not 18+"}
              </button>
            ) : (
              <button type="button" className="button small secondary" onClick={() => onAdultMark(data.markedAdult ? null : true)}>
                {data.markedAdult ? "Undo: not 18+" : "Mark as 18+"}
              </button>
            )}
          </section>
          <section>
            <h4>Version</h4>
            <VersionChip mangaId={mangaId} version={data.version ?? null} preferred={data.preferredVersion ?? null} onChanged={onVersions} />
          </section>
          <section>
            <h4>Other names and listings</h4>
            {(data.mergedWith ?? []).length > 0 ? (
              <div className="mergeRow">
                <span className="muted small">Also listed as</span>
                {(data.mergedWith ?? [])
                  .filter((m) => !m.primary)
                  .map((m) => (
                    <span key={m.key} className="mergedName">
                      <span>
                        {tidyTitle(m.title)}
                        {m.own && <span className="muted"> (this source)</span>}
                      </span>
                      {!m.canon && (
                        <button type="button" aria-label={`Unmerge ${m.title}`} title="Unmerge" onClick={() => onUnmerge(m)}>×</button>
                      )}
                    </span>
                  ))}
              </div>
            ) : (
              <p className="muted small">Listed under another name somewhere? Merge them so they count as one series.</p>
            )}
            <div className="manageActions">
              {(data.mergedWith ?? []).length > 0 && (
                <button type="button" className="button small secondary" onClick={onDisplay}>Name, cover, tags…</button>
              )}
              <button type="button" className="button small secondary" onClick={onMerge}>
                {(data.mergedWith ?? []).length > 0 ? "Merge another" : "Merge"}
              </button>
            </div>
          </section>
          {onCollection && (
            <section>
              <h4>Collection</h4>
              <p className="muted small">{collection ? `Part of ${collection.name}.` : "Are there other parts of this, listed separately? Put them together in order. They stay separate works, unlike a merge."}</p>
              <button type="button" className="button small secondary" onClick={onCollection}>{collection ? "Edit collection" : "Start a collection"}</button>
            </section>
          )}
          <section>
            <h4>MangaBaka</h4>
            <p className="muted small">
              {baka?.match ? (
                <>
                  Matched to <a href={baka.match.url} target="_blank" rel="noreferrer">{baka.match.title}</a>
                  {baka.match.manual ? " (picked by you)" : ""}
                  {baka.match.contentRating ? `, rated ${baka.match.contentRating}` : ""}.
                </>
              ) : baka?.status === "none-manual" ? (
                "Marked as not on MangaBaka."
              ) : baka?.status === "unavailable" ? (
                "MangaBaka isn't answering right now."
              ) : baka ? (
                "Not found on MangaBaka."
              ) : (
                "Looking it up…"
              )}
            </p>
            <button type="button" className="button small secondary" onClick={onMatch}>
              {baka?.match ? "Change match" : "Find it"}
            </button>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}
