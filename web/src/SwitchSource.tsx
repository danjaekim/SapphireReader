import { useEffect, useState } from "react";
import { alternatives, switchSource, type Alternative } from "./api";
import { readHref, replaceHash, seriesHref } from "./route";
import { forgetLibraryIds } from "./shared";
import { toast, toastError } from "./toast";

/**
 * The way out when a series' source can't be reached: carry on with the same series on another one. One other source
 * is a single button; several open a short list. In the library, the entry, shelves and place move along.
 */
export function SwitchSource({ mangaId, others, chapterNumber, onSwitched }: {
  mangaId: number;
  /** The other sources, when the page has already looked (null while it's looking); left out, they're looked up here. */
  others?: Alternative[] | null;
  /** Reading: open this chapter there. */
  chapterNumber?: number;
  onSwitched?: () => void;
}) {
  const [found, setFound] = useState<Alternative[] | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const own = others === undefined;
  useEffect(() => {
    if (!own) return;
    let live = true;
    setFound(null);
    alternatives(mangaId).then((r) => live && setFound(r.alternatives), () => live && setFound([]));
    return () => {
      live = false;
    };
  }, [mangaId, own]);
  const list = own ? found : others;

  async function go(a: Alternative) {
    setBusy(true);
    try {
      const r = await switchSource(mangaId, a.mangaId, chapterNumber);
      forgetLibraryIds();
      onSwitched?.();
      replaceHash(r.chapterId !== null ? readHref(r.mangaId, r.chapterId) : seriesHref(r.mangaId));
      toast(r.inLibrary ? `Moved to ${a.sourceName}, with your place.` : `Switched to ${a.sourceName}.`, r.inLibrary ? {
        action: {
          label: "Undo",
          run: () => void switchSource(r.mangaId, mangaId).then(
            () => {
              forgetLibraryIds();
              replaceHash(seriesHref(mangaId));
            },
            () => toastError("Couldn't move it back. Try again."),
          ),
        },
      } : {});
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Couldn't switch. Try again.");
      setBusy(false);
    }
  }

  if (list === null) return <span className="muted small" role="status">Looking for other sources…</span>;
  if (list.length === 0) return <span className="muted small">No other source has it.</span>;
  const label = (a: Alternative) => `${a.sourceName}${a.version ? ` (${a.version})` : ""}`;
  const upTo = (a: Alternative) => (a.latestNumber !== null ? `up to Ch. ${a.latestNumber}` : "");
  if (list.length === 1) {
    return (
      <button type="button" className="button small secondary" disabled={busy} title={upTo(list[0])} onClick={(e) => { e.stopPropagation(); void go(list[0]); }}>
        {busy ? "Switching…" : `Switch to ${label(list[0])}`}
      </button>
    );
  }
  return (
    <span className="switchSource" onClick={(e) => e.stopPropagation()}>
      <button type="button" className="button small secondary" disabled={busy} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {busy ? "Switching…" : "Switch source"}
      </button>
      {open && !busy && (
        <span className="switchList">
          {list.map((a) => (
            <button key={a.mangaId} type="button" onClick={() => void go(a)}>
              <span>{label(a)}</span> <span className="muted small">{upTo(a)}</span>
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
