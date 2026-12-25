import { useEffect, useState, type ReactNode } from "react";
import { bulkDownload, bulkRead, bulkRemove, bulkRestore, bulkShelves, type Category, type LibraryItem } from "./api";
import { forgetLibraryIds } from "./shared";
import { tidyTitle } from "./titles";
import { toast, toastError } from "./toast";

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const seriesCount = (n: number) => count(n, "series", "series");
/** Removing more than this many asks first; fewer just offers Undo. */
const ASK_ABOVE = 10;

/** The bar for the Library's Select mode, with what can be done to every picked series at once. */
export function LibrarySelectBar({
  shown,
  picked,
  cats,
  onPick,
  onChanged,
  onDone,
  onEditShelves,
}: {
  shown: LibraryItem[];
  picked: LibraryItem[];
  cats: Category[];
  onPick: (ids: number[]) => void;
  /** Something changed on the server: load the library again. */
  onChanged: () => void;
  onDone: () => void;
  onEditShelves: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<"shelves" | "read" | "download" | "remove" | null>(null);
  const ids = picked.map((i) => i.mangaId);
  const unread = picked.reduce((n, i) => n + (i.unread ?? 0), 0);
  const uncounted = picked.some((i) => i.unread === null);

  /** Runs one action and says what really happened; series it couldn't do stay picked. */
  async function run<T extends { done: number[]; failed: number[] }>(work: () => Promise<T>, says: (r: T) => string, problem: string, undo?: (r: T) => () => Promise<unknown>) {
    setAsk(null);
    setBusy(true);
    const picks = picked;
    try {
      const r = await work();
      const missed = picks.filter((i) => r.failed.includes(i.mangaId)).map((i) => tidyTitle(i.title));
      const names = missed.slice(0, 2).join(", ") + (missed.length > 2 ? ` and ${missed.length - 2} more` : "");
      const trouble = r.failed.length ? `${problem} ${names || seriesCount(r.failed.length)}.` : "";
      if (r.done.length === 0) toastError(trouble || "Nothing changed.");
      else {
        const back = undo?.(r);
        toast([says(r), trouble].filter(Boolean).join(" "), {
          kind: r.failed.length ? "error" : "ok",
          action: back && {
            label: "Undo",
            run: () => void back().then(onChanged, (e: unknown) => toastError(e instanceof Error ? e.message : "Couldn't undo that.")),
          },
        });
      }
      onChanged();
      if (r.failed.length) onPick(r.failed);
      else onDone();
    } catch (e) {
      toastError(e instanceof Error ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const moveTo = (shelf: Category | null, keep: boolean) => {
    const before = picked.map((i) => ({ mangaId: i.mangaId, shelves: i.categories }));
    const after = picked.map((i) => ({ mangaId: i.mangaId, shelves: shelf ? [...new Set([...(keep ? i.categories : []), shelf.id])] : [] }));
    void run(
      () => bulkShelves(after),
      (r) => (shelf ? `${keep ? "Added" : "Moved"} ${seriesCount(r.done.length)} to ${shelf.name}.` : `Took ${seriesCount(r.done.length)} off every shelf.`),
      "Couldn't move",
      (r) => () => bulkShelves(before.filter((b) => r.done.includes(b.mangaId))),
    );
  };
  const remove = () =>
    run(
      () => bulkRemove(ids).then((r) => (forgetLibraryIds(), r)),
      (r) => `Removed ${seriesCount(r.done.length)} from your library.`,
      "Couldn't remove",
      (r) => () => bulkRestore(r.undo).finally(forgetLibraryIds),
    );
  const nothingUnread = () => {
    if (unread > 0 || uncounted) return false;
    toast(`Nothing unread in ${picked.length === 1 ? "that one" : "those"}.`);
    return true;
  };

  const none = busy || picked.length === 0;
  return (
    <>
      <div className="pickBar libPick" role="toolbar" aria-label="Selected series">
        <span className="pickCount" aria-live="polite">{picked.length} selected</span>
        <button type="button" className="linkish" onClick={() => onPick(shown.map((i) => i.mangaId))}>All</button>
        {picked.length > 0 && <button type="button" className="linkish" onClick={() => onPick([])}>None</button>}
        <span className="pickActions">
          <button type="button" className="button small secondary" disabled={none} onClick={() => setAsk("shelves")}>Shelf</button>
          <button type="button" className="button small secondary" disabled={none} onClick={() => nothingUnread() || setAsk("read")}>Mark read</button>
          <button type="button" className="button small secondary" disabled={none} onClick={() => nothingUnread() || setAsk("download")}>Download</button>
          <button type="button" className="button small secondary" disabled={none} onClick={() => (picked.length > ASK_ABOVE ? setAsk("remove") : void remove())}>Remove</button>
        </span>
      </div>
      {ask === "shelves" && <ShelfSheet cats={cats} count={picked.length} onPick={moveTo} onEdit={() => { setAsk(null); onEditShelves(); }} onClose={() => setAsk(null)} />}
      {ask === "read" && (
        <Confirm
          title={`Mark ${unread ? count(unread, "chapter") : "every chapter"} read?`}
          yes="Mark read"
          onYes={() =>
            void run(
              () => bulkRead(ids),
              (r) => `Marked ${count(r.chapters, "chapter")} read in ${seriesCount(r.done.length)}.`,
              "No saved chapter list for",
            )
          }
          onClose={() => setAsk(null)}
        >
          Everything out so far in {seriesCount(picked.length)} will count as read, and your place moves to the last chapter. If read downloads
          are deleted automatically, theirs go too. There's no Undo for this.
        </Confirm>
      )}
      {ask === "download" && (
        <Confirm
          title={`Download ${unread ? `up to ${count(unread, "chapter")}` : "every unread chapter"}?`}
          yes="Download"
          onYes={() =>
            void run(
              () => bulkDownload(ids),
              (r) => (r.queued ? `Added ${count(r.queued, "chapter")} to the NAS downloads.` : "Those chapters are already downloaded or waiting."),
              "No saved chapter list for",
            )
          }
          onClose={() => setAsk(null)}
        >
          The unread chapters of {seriesCount(picked.length)} are saved to the NAS one at a time, so your sources aren't flooded. A long list can
          take hours. You can cancel what's still waiting on the Downloads page.
        </Confirm>
      )}
      {ask === "remove" && (
        <Confirm title={`Remove ${seriesCount(picked.length)}?`} yes="Remove" onYes={() => void remove()} onClose={() => setAsk(null)}>
          They leave your library and its shelves. What you've read is kept, and you can undo it right after.
        </Confirm>
      )}
    </>
  );
}

function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="sheetBackdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        <div className="sheetHandle" aria-hidden="true" />
        <h3>{label}</h3>
        {children}
      </div>
    </div>
  );
}

function Confirm({ title, yes, onYes, onClose, children }: { title: string; yes: string; onYes: () => void; onClose: () => void; children: ReactNode }) {
  return (
    <Sheet label={title} onClose={onClose}>
      <p>{children}</p>
      <div className="confirmRow">
        <button type="button" className="button secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="button" onClick={onYes}>{yes}</button>
      </div>
    </Sheet>
  );
}

function ShelfSheet({ cats, count: n, onPick, onEdit, onClose }: { cats: Category[]; count: number; onPick: (shelf: Category | null, keep: boolean) => void; onEdit: () => void; onClose: () => void }) {
  const [keep, setKeep] = useState(false);
  return (
    <Sheet label={`Move ${seriesCount(n)} to a shelf`} onClose={onClose}>
      {cats.length === 0 ? (
        <p className="muted">You don't have any shelves yet.</p>
      ) : (
        <>
          <div className="tagOpts">
            {cats.map((c) => <button key={c.id} type="button" className="tagOpt" onClick={() => onPick(c, keep)}>{c.name}</button>)}
            {!keep && <button type="button" className="tagOpt" onClick={() => onPick(null, false)}>No shelf</button>}
          </div>
          <label className="keepShelves">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep them on their other shelves too
          </label>
        </>
      )}
      <div className="confirmRow">
        <button type="button" className="button secondary" onClick={onClose}>Cancel</button>
        {cats.length === 0 && <button type="button" className="button" onClick={onEdit}>Add shelves</button>}
      </div>
    </Sheet>
  );
}
