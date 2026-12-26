import { type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { type Collection, collection as loadCollection, type CollectionEntry, groupOpenId, moreForCollection, resetCollection, saveCollection, search, series, thumbnailUrl } from "./api";
import { entryLabel, openEntry, partsOf } from "./collections";
import { Loading } from "./Loading";
import { backTo, collectionHref, goBack, navigate, readHref, replaceHash, seriesHref } from "./route";
import { tidyTitle } from "./titles";
import { toast, toastError } from "./toast";
import { useDialog } from "./useDialog";

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** A doujin series whose parts are listed separately: every entry in order, and (with `?edit=1`) the page to put it right. */
export function CollectionPage({ id, editing }: { id: number; editing: boolean }) {
  const [c, setC] = useState<Collection | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    setC(null);
    setError(null);
    loadCollection(id).then((r) => !stale && setC(r.collection), (e) => !stale && setError(message(e, "Couldn't load this collection.")));
    return () => {
      stale = true;
    };
  }, [id]);
  if (error) {
    return (
      <>
        <a className="back" href="#/" onClick={(e) => { e.preventDefault(); goBack(); }}>← Back</a>
        <p className="bad">{error}</p>
      </>
    );
  }
  if (!c) return <Loading label="Loading collection…" />;
  return editing ? <Edit c={c} onSaved={setC} /> : <View c={c} />;
}

function Entry({ e, up }: { e: CollectionEntry; up: boolean }) {
  return (
    <li>
      <a href={seriesHref(e.mangaId)} title={e.title}>
        <span className={`colCover ${up ? "up" : ""}`}>
          <img src={thumbnailUrl(e.mangaId)} alt="" loading="lazy" width={150} height={225} />
          {e.read && <span className="readTick" aria-hidden="true">✓</span>}
        </span>
        <span className="colText">
          <span className="muted small">{entryLabel(e)}</span>
          <strong>{tidyTitle(e.title)}</strong>
          <span className="muted small">{e.sourceName}{e.copies > 1 ? ` · ${e.copies} copies` : ""}</span>
        </span>
        {(e.read || up) && <span className={`colState small ${e.read ? "good" : "accent"}`}>{e.read ? "Read" : "Up next"}</span>}
      </a>
    </li>
  );
}

function View({ c }: { c: Collection }) {
  const [opening, setOpening] = useState(false);
  const parts = partsOf(c.entries);
  const comps = c.entries.filter((e) => e.kind === "comp");
  const read = parts.filter((e) => e.read).length;
  // The first unread part after the last one you've read; with none after it, any you skipped.
  const last = parts.map((e) => e.read).lastIndexOf(true);
  const next = parts.slice(last + 1).find((e) => !e.read) ?? parts.find((e) => !e.read) ?? null;
  const go = async () => {
    if (!next) return;
    setOpening(true);
    try {
      navigate(readHref(next.mangaId, await openEntry(next.mangaId)));
    } catch (e) {
      toastError(message(e, "Couldn't open that part."));
    } finally {
      setOpening(false);
    }
  };
  return (
    <section className="collectionPage">
      <a className="back" href="#/" onClick={(e) => { e.preventDefault(); goBack(); }}>← Back</a>
      <header className="colHead">
        <div>
          <h2>{c.name}</h2>
          <p className="muted">Collection{c.by.length > 0 ? ` by ${c.by.join(", ")}` : ""}</p>
        </div>
        <div className="colActions">
          {next ? (
            <button type="button" className="button" disabled={opening} onClick={() => void go()}>{opening ? "Opening…" : `${read > 0 ? "Continue" : "Start"}: ${entryLabel(next)}`}</button>
          ) : (
            parts.length > 0 && <span className="button caughtUp">All read ✓</span>
          )}
          <a className="button secondary" href={collectionHref(c.id, true)}>Edit</a>
        </div>
      </header>
      <div className="bar" aria-hidden="true"><i style={{ width: `${parts.length ? (read / parts.length) * 100 : 0}%` }} /></div>
      <p className="muted small colCount">{read} of {parts.length} read</p>
      <ul className="colList">{parts.map((e) => <Entry key={e.mangaId} e={e} up={e === next} />)}</ul>
      {comps.length > 0 && (
        <>
          <h3>Compilations</h3>
          <ul className="colList">{comps.map((e) => <Entry key={e.mangaId} e={e} up={false} />)}</ul>
        </>
      )}
    </section>
  );
}

/** A row while editing. `added` ones aren't known to the server yet, so they bring their name and source. */
interface Row {
  ids: number[];
  title: string;
  label: string;
  added?: { sourceId: string; sourceName: string };
}

function Edit({ c, onSaved }: { c: Collection; onSaved: (c: Collection) => void }) {
  const [name, setName] = useState(c.name);
  const [rows, setRows] = useState<Row[]>(() => c.entries.map((e) => ({ ids: [e.mangaId, ...e.ids.filter((i) => i !== e.mangaId)], title: e.title, label: e.label })));
  const [out, setOut] = useState<Row[]>(() => c.removed.map((r) => ({ ids: [r.mangaId], title: r.title, label: r.label })));
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const { list, drag, grab } = useReorder(rows.length, (from, to) => setRows((r) => moved(r, from, to)));

  const put = (row: Row) =>
    setRows((r) => {
      // Ahead of the compilations, which stay at the end.
      let at = r.length;
      while (at > 0 && /^\s*\d[\d.]*\s*[-–—]\s*\d|^compilation$/i.test(r[at - 1].label)) at--;
      return [...r.slice(0, at), row, ...r.slice(at)];
    });
  const add = (m: { mangaId: number; title: string; sourceId: string; sourceName: string }) => {
    const back = out.find((o) => o.ids.includes(m.mangaId));
    if (back) setOut((o) => o.filter((x) => x !== back));
    const top = Math.max(0, ...rows.map((r) => (/^\d+(\.\d+)?$/.test(r.label.trim()) ? Number(r.label) : 0)));
    put(back ?? { ids: [m.mangaId], title: m.title, label: String(Math.floor(top) + 1), added: { sourceId: m.sourceId, sourceName: m.sourceName } });
    toast(`Added ${tidyTitle(m.title)}.`);
  };
  const done = async () => {
    if (rows.length === 0 || !name.trim()) return toastError(rows.length === 0 ? "Keep at least one entry." : "Give the collection a name.");
    setBusy(true);
    try {
      const r = await saveCollection(c.id, {
        name,
        entries: rows.map((x) => ({ ids: x.ids, label: x.label, ...(x.added ? { title: x.title, ...x.added } : {}) })),
        removed: out.flatMap((x) => x.ids),
      });
      onSaved(r.collection);
      toast("Collection saved.");
      backTo(collectionHref(c.id));
    } catch (e) {
      toastError(message(e, "Couldn't save the collection."));
    } finally {
      setBusy(false);
    }
  };
  const reset = async () => {
    setBusy(true);
    try {
      const r = await resetCollection(c.id);
      toast(r.collection ? "Back to what Sapphire finds on its own." : "Sapphire finds no related entries on its own, so the collection is gone.");
      if (!r.collection) return replaceHash(seriesHref(r.mangaId));
      if (r.collection.id === c.id) onSaved(r.collection);
      replaceHash(collectionHref(r.collection.id));
    } catch (e) {
      toastError(message(e, "Couldn't reset the collection."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="collectionPage colEdit">
      <header className="colHead">
        <h2>Edit collection</h2>
        <div className="colActions">
          <button type="button" className="button secondary" onClick={() => backTo(collectionHref(c.id))}>Cancel</button>
          <button type="button" className="button" disabled={busy} onClick={() => void done()}>{busy ? "Saving…" : "Done"}</button>
        </div>
      </header>
      <label className="colName">
        <span className="muted small">Name</span>
        <input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="colHint muted small"><span>Drag to reorder</span><span>Part</span></div>
      <ul className="colRows" ref={list}>
        {rows.map((r, i) => {
          const t = tidyTitle(r.title);
          return (
            <li key={r.ids[0]} className={drag?.from === i ? "dragging" : ""} style={drag ? shift(drag, i) : undefined}>
              <button
                type="button"
                className="colGrip"
                aria-label={`Move ${t}. Position ${i + 1} of ${rows.length}. Use the up and down arrow keys.`}
                onPointerDown={(e) => grab(e, i)}
                onKeyDown={(e) => {
                  const to = e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : -1;
                  if (to < 0 || to >= rows.length) return;
                  e.preventDefault();
                  setRows((x) => moved(x, i, to));
                }}
              >
                <span aria-hidden="true">⠿</span>
              </button>
              <img src={thumbnailUrl(r.ids[0], "small")} alt="" width={36} height={54} draggable={false} />
              <span className="colText">
                <a href={seriesHref(r.ids[0])} title={r.title}>{t}</a>
                {r.ids.length > 1 && (
                  <span className="muted small">
                    {r.ids.length} copies{" "}
                    <button type="button" className="linkish small" title="They're different works: give each its own spot" onClick={() => setRows((x) => x.flatMap((y) => (y === r ? y.ids.map((id) => ({ ...y, ids: [id] })) : [y])))}>Split</button>
                  </span>
                )}
              </span>
              <input value={r.label} maxLength={40} aria-label={`Part label for ${t}`} title='A number, a range like "1-3" for a compilation, or a word like "After"' onChange={(e) => setRows((x) => x.map((y, k) => (k === i ? { ...y, label: e.target.value } : y)))} />
              <button type="button" className="iconBtn" aria-label={`Remove ${t}`} onClick={() => { setRows((x) => x.filter((_, k) => k !== i)); setOut((o) => [...o, r]); }}>✕</button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="button secondary colAdd" onClick={() => setAdding(true)}>+ Add an entry</button>
      {out.length > 0 && (
        <>
          <h3>Removed</h3>
          <ul className="colRows">
            {out.map((r) => (
              <li key={r.ids[0]}>
                <img src={thumbnailUrl(r.ids[0], "small")} alt="" loading="lazy" width={36} height={54} />
                <span className="colText muted">{tidyTitle(r.title)}</span>
                <button type="button" className="button small secondary" onClick={() => { setOut((o) => o.filter((x) => x !== r)); put(r); }}>Put back</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {c.edited && <button type="button" className="linkish" disabled={busy} onClick={() => void reset()}>Reset to automatic</button>}
      {adding && <AddSheet id={c.id} have={new Set(rows.flatMap((r) => r.ids))} onAdd={add} onClose={() => setAdding(false)} />}
    </section>
  );
}

const moved = <T,>(list: T[], from: number, to: number): T[] => {
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
};

interface Drag {
  from: number;
  to: number;
  /** How far the held row has moved, and how tall it is. */
  dy: number;
  height: number;
}
/** While dragging, rows only move by transform; the list itself changes on letting go. */
function shift(d: Drag, i: number): CSSProperties | undefined {
  if (i === d.from) return { transform: `translateY(${d.dy}px)`, transition: "none" };
  if (i > d.from && i <= d.to) return { transform: `translateY(${-d.height}px)` };
  if (i < d.from && i >= d.to) return { transform: `translateY(${d.height}px)` };
}
function useReorder(count: number, onMove: (from: number, to: number) => void) {
  const list = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  function grab(e: ReactPointerEvent, from: number) {
    if (e.button !== 0 || !list.current || count < 2) return;
    e.preventDefault();
    stop.current?.();
    // Where every row's middle is on the page, before anything moves.
    const boxes = Array.from(list.current.children, (el) => el.getBoundingClientRect()).map((r) => ({ middle: r.top + window.scrollY + r.height / 2, height: r.height }));
    const pointer = e.pointerId;
    const startY = e.clientY + window.scrollY;
    let y = e.clientY;
    let now: Drag = { from, to: from, dy: 0, height: boxes[from].height };
    const update = () => {
      const dy = y + window.scrollY - startY;
      const middle = boxes[from].middle + dy;
      let to = from;
      while (to < boxes.length - 1 && middle > boxes[to + 1].middle) to++;
      while (to > 0 && middle < boxes[to - 1].middle) to--;
      now = { ...now, dy, to };
      setDrag(now);
    };
    // Near the top or bottom of the screen the page scrolls along.
    const timer = window.setInterval(() => {
      const by = y < 110 ? -8 : y > window.innerHeight - 110 ? 8 : 0;
      if (!by || now.dy === 0) return;
      window.scrollBy(0, by);
      update();
    }, 16);
    const onPointer = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      y = ev.clientY;
      update();
    };
    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      stop.current?.();
      if (ev.type === "pointerup" && now.to !== from) onMove(from, now.to);
    };
    window.addEventListener("pointermove", onPointer);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    stop.current = () => {
      window.clearInterval(timer);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      stop.current = null;
      setDrag(null);
    };
    setDrag(now);
  }
  return { list, drag, grab };
}

interface Pick {
  mangaId: number;
  title: string;
  sourceId: string;
  sourceName: string;
}
function AddSheet({ id, have, onAdd, onClose }: { id: number; have: Set<number>; onAdd: (m: Pick) => void; onClose: () => void }) {
  const dialog = useDialog(onClose);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Pick[] | null>(null);
  const [more, setMore] = useState<{ by: string[]; answered: boolean; items: Pick[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    let stale = false;
    moreForCollection(id).then((r) => !stale && setMore(r), () => !stale && setMore({ by: [], answered: false, items: [] }));
    return () => {
      stale = true;
      document.body.style.overflow = prev;
    };
  }, [id]);
  const term = q.trim();
  const ready = term.length >= 2 || /^\d+$/.test(term);
  const run = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const byId = /^(?:.*\/series\/)?(\d+)\/?$/.exec(term);
      if (byId) {
        const d = await series(Number(byId[1])).catch(() => null);
        setFound(d ? [{ mangaId: Number(byId[1]), title: d.sourceTitle ?? d.manga.title, sourceId: d.manga.sourceId, sourceName: d.manga.sourceName ?? "Source" }] : []);
        return;
      }
      setFound(
        (await search(term)).groups.map((g) => {
          const h = g.hits.find((x) => x.mangaId === groupOpenId(g)) ?? g.hits[0];
          return { mangaId: h.mangaId, title: h.title, sourceId: h.sourceId, sourceName: h.sourceName };
        }),
      );
    } catch (err) {
      setError(message(err, "Search failed."));
    } finally {
      setBusy(false);
    }
  };
  const list = (items: Pick[]) => (
    <ul className="mergeList">
      {items.map((m) => (
        <li key={m.mangaId}>
          <img src={thumbnailUrl(m.mangaId, "small")} alt="" loading="lazy" width={40} height={58} />
          <span className="mergeInfo">
            <strong title={m.title}>{tidyTitle(m.title)}</strong>
            <span className="muted small">{m.sourceName}</span>
          </span>
          {have.has(m.mangaId) ? <span className="muted small">Added ✓</span> : <button type="button" className="button small secondary" aria-label={`Add ${tidyTitle(m.title)}`} onClick={() => onAdd(m)}>Add</button>}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="sheetBackdrop" onClick={onClose}>
      <div ref={dialog} className="sheet tall filterSheet mergeSheet" role="dialog" aria-modal="true" aria-label="Add an entry" onClick={(e) => e.stopPropagation()}>
        <div className="sheetHandle" aria-hidden="true" />
        <header className="filterSheetHead">
          <h3>Add an entry</h3>
          <button type="button" className="iconBtn" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <form className="mergeFind" onSubmit={run}>
          <input type="search" value={q} onChange={(e) => { setQ(e.target.value); if (!e.target.value) setFound(null); }} placeholder="Name, or a series address" aria-label="Search by name, or paste a series address" data-autofocus />
          <button type="submit" className="button small" disabled={busy || !ready}>{busy ? "Searching…" : "Search"}</button>
        </form>
        <div className="filterSheetBody">
          {error && <p className="bad small">{error}</p>}
          {found ? (
            found.length > 0 ? list(found) : <p className="muted">Nothing found.</p>
          ) : !more ? (
            <Loading label="Looking for more by the same artist…" />
          ) : more.items.length > 0 ? (
            <>
              <h4 className="colMore">More by {more.by.join(", ")}</h4>
              {list(more.items)}
            </>
          ) : (
            <p className="muted">{more.answered ? "Nothing else found by the same artist. Try a search." : "Couldn't look up the artist's other works. Try a search."}</p>
          )}
        </div>
      </div>
    </div>
  );
}
