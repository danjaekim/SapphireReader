import { useDialog } from "./useDialog";
import { Loading } from "./Loading";
import { TrashIcon } from "./icons";
import { toast, toastError } from "./toast";
import { tidyTitle } from "./titles";
import { useEffect, useState, type MouseEvent } from "react";
import { categories as loadCategories, createCategory, deleteCategory, restoreCategory, library, openChapter, renameCategory, thumbnailUrl, type Category, type LibraryItem } from "./api";
import { useLibraryCheck } from "./libraryCheck";
import { navigate, pageHref, readHref, seriesHref } from "./route";
import { choicesOf, filterParams, filtersFrom, knownFilters, LIB_SORTS, matchesFilters, sortLibrary, type LibraryFilters, type LibSort } from "./libraryFilter";
import { LibraryFilterBar } from "./LibraryFilters";
import { LibrarySelectBar } from "./LibrarySelect";
import { chapterText } from "./util";
import { bestRating, useRating } from "./shared";

/** Finished the chapter you were on: ask for the next unread one when tapped, not for every card up front. */
function openNext(e: MouseEvent, mangaId: number) {
  if (e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  openChapter(mangaId).catch(() => null).then((id) => navigate(id ? readHref(mangaId, id) : seriesHref(mangaId)));
}

/** Cover tap: Continue reading cards jump to the reader; caught-up and not-started ones open the series page. */
function Card({ item, resume = false, pick }: { item: LibraryItem; resume?: boolean; pick?: { on: boolean; toggle: () => void } }) {
  const p = item.progress;
  const rating = bestRating(useRating(item.title));
  // Your saved place can lag behind chapters you've already finished, so show whichever is further.
  const at = p ? Math.max(p.chapterNumber, item.readThrough ?? -1) : -1;
  const pct = p && item.latestNumber ? Math.min(100, Math.round((Math.max(at, 0) / item.latestNumber) * 100)) : 0;
  return (
    <li className={`gridCard ${pick ? "picking" : ""} ${pick?.on ? "picked" : ""}`}>
      {pick && (
        <button type="button" className="pickOverlay" aria-pressed={pick.on} aria-label={`${pick.on ? "Deselect" : "Select"} ${tidyTitle(item.title)}`} onClick={pick.toggle}>
          <span className="pickBox" aria-hidden="true">{pick.on ? "✓" : ""}</span>
        </button>
      )}
      <a
        href={resume && item.openChapterId ? readHref(item.mangaId, item.openChapterId) : seriesHref(item.mangaId)}
        onClick={resume && !item.openChapterId ? (e) => openNext(e, item.mangaId) : undefined}
        className="gridCover"
      >
        <img src={thumbnailUrl(item.mangaId)} alt="" loading="lazy" />
        {item.unread ? <span className="badge new">{item.unread} unread</span> : null}
        {rating && <span className="badge score" title={`${rating.source} rating`}>★ {rating.value.toFixed(1)}</span>}
      </a>
      <a href={seriesHref(item.mangaId)} className="gridTitle" title={item.title}>{tidyTitle(item.title)}</a>
      {p && <div className="bar"><i style={{ width: `${pct}%` }} /></div>}
      <span className="muted gridMeta">
        {p ? `${at >= 0 ? chapterText(at) : p.chapterName}${item.latestNumber ? ` of ${Math.floor(item.latestNumber)}` : ""}` : "not started"}
        {item.sourceName ? ` · ${item.sourceName}` : ""}
      </span>
    </li>
  );
}

function savedSort(): LibSort {
  try {
    const v = localStorage.getItem("sapphire.librarySort");
    return LIB_SORTS.some((s) => s.id === v) ? (v as LibSort) : "recent";
  } catch {
    return "recent";
  }
}

export function Library({ params }: { params: URLSearchParams }) {
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [sort, setSort] = useState<LibSort>(savedSort);
  const [filter, setFilter] = useState("");
  const [cats, setCats] = useState<Category[]>([]);
  const [shelf, setShelf] = useState<number | "all">("all");
  const [editing, setEditing] = useState(false);
  // Select mode: the picked series by id (null: off).
  const [chosen, setChosen] = useState<Set<number> | null>(null);

  useEffect(() => {
    loadCategories().then((r) => setCats(r.categories), () => {});
  }, []);
  const [error, setError] = useState<string | null>(null);

  const load = () => library().then((r) => setItems(r.items), (e: unknown) => setError(e instanceof Error ? e.message : "Couldn't load the library."));
  useEffect(() => {
    void load();
  }, []);
  const check = useLibraryCheck(() => void load());

  if (error) return <p className="bad">{error}</p>;
  if (!items) return <Loading label="Loading your library…" />;
  if (items.length === 0) return <p className="muted">Nothing here yet. Open a series from Search and tap Add to library.</p>;

  // The server already lists most recently read first.
  const needle = filter.trim().toLowerCase();
  const choices = choicesOf(items);
  const filters = knownFilters(filtersFrom(params), choices);
  const filtering = filters.sources.length + filters.tags.length > 0 || filters.state !== null;
  const setFilters = (f: LibraryFilters) => navigate(pageHref("library", filterParams(f)));
  const shown = sortLibrary(
    items.filter((i) => (!needle || i.title.toLowerCase().includes(needle)) && (shelf === "all" || i.categories.includes(shelf)) && matchesFilters(i, filters)),
    sort,
  );
  const reading = shown.filter((i) => i.progress && (i.unread ?? 1) > 0);
  const rest = shown.filter((i) => !reading.includes(i));
  // Series a filter hides don't count as picked, so an action never touches something out of sight.
  const picked = chosen ? shown.filter((i) => chosen.has(i.mangaId)) : [];
  const pickOf = (id: number) =>
    chosen
      ? {
          on: chosen.has(id),
          toggle: () => {
            const next = new Set(chosen);
            next.has(id) ? next.delete(id) : next.add(id);
            setChosen(next);
          },
        }
      : undefined;
  return (
    <>
      <div className="tabRow libTabs" role="tablist" aria-label="Shelves">
        <button type="button" role="tab" aria-selected={shelf === "all"} className={`chip ${shelf === "all" ? "on" : ""}`} onClick={() => setShelf("all")}>
          All <span className="chipCount">{items.length}</span>
        </button>
        {cats.map((c) => (
          <button key={c.id} type="button" role="tab" aria-selected={shelf === c.id} className={`chip ${shelf === c.id ? "on" : ""}`} onClick={() => setShelf(c.id)}>
            {c.name} <span className="chipCount">{items.filter((i) => i.categories.includes(c.id)).length}</span>
          </button>
        ))}
        <button type="button" className="chip ghost" onClick={() => setEditing(true)} aria-label={cats.length ? "Edit shelves" : "Add shelves"}>
          {cats.length ? <><span aria-hidden="true">✎</span> Edit</> : "+ Add shelves"}
        </button>
      </div>
      {editing && (
        <ShelfEditor
          cats={cats}
          onChange={(next) => {
            setCats(next);
            if (shelf !== "all" && !next.some((c) => c.id === shelf)) setShelf("all");
          }}
          onRestored={() => void library().then((r) => setItems(r.items), () => {})}
          onClose={() => setEditing(false)}
        />
      )}
      <div className="toolbar">
        <input
          type="search"
          className="jump"
          placeholder="Filter library"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Filter your library by title"
        />
        <button type="button" className="linkish" onClick={check.start} disabled={check.pressed}>
          {check.label ?? "Check for new chapters"}
        </button>
        <label className="sort-select">
          <span>Sort</span>
          <select
            value={sort}
            onChange={(e) => {
              const v = e.target.value as LibSort;
              setSort(v);
              try {
                localStorage.setItem("sapphire.librarySort", v);
              } catch {
                // Not remembered; fine.
              }
            }}
          >
            {LIB_SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
      </div>
      <LibraryFilterBar
        filters={filters}
        choices={choices}
        onChange={setFilters}
        extra={
          <button type="button" className={`filterBtn ${chosen ? "on" : ""}`} aria-pressed={!!chosen} onClick={() => setChosen(chosen ? null : new Set())}>
            {chosen ? "Cancel" : "Select"}
          </button>
        }
      />
      {chosen && (
        <LibrarySelectBar
          shown={shown}
          picked={picked}
          cats={cats}
          onPick={(ids) => setChosen(new Set(ids))}
          onChanged={() => void library().then((r) => setItems(r.items), () => {})}
          onDone={() => setChosen(null)}
          onEditShelves={() => setEditing(true)}
        />
      )}
      {shown.length === 0 &&
        (needle || filtering ? (
          <div className="libEmpty">
            <p className="muted">No series{shelf === "all" ? "" : " on this shelf"} match {needle ? `"${filter.trim()}"${filtering ? " and these filters" : ""}` : "these filters"}.</p>
            <button
              type="button"
              className="button secondary small"
              onClick={() => {
                setFilter("");
                if (filtering) setFilters({ sources: [], tags: [], state: null });
              }}
            >
              Show everything{shelf === "all" ? "" : " on this shelf"}
            </button>
          </div>
        ) : (
          <p className="muted">No series on this shelf yet. Open a series and pick its shelves under Add to library.</p>
        ))}
      {reading.length > 0 && <h3>Continue reading</h3>}
      <ul className="grid">{reading.map((i) => <Card key={i.mangaId} item={i} resume pick={pickOf(i.mangaId)} />)}</ul>
      {rest.length > 0 && <h3>{reading.length ? "Everything else" : "Library"}</h3>}
      <ul className="grid">{rest.map((i) => <Card key={i.mangaId} item={i} pick={pickOf(i.mangaId)} />)}</ul>
    </>
  );
}

/** Add, rename and remove shelves (e.g. Reading, Plan to read, Dropped). */
function ShelfEditor({ cats, onChange, onRestored, onClose }: { cats: Category[]; onChange: (c: Category[]) => void; onRestored: () => void; onClose: () => void }) {
  const dialog = useDialog(onClose);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const run = async (p: Promise<{ categories: Category[] }>) => {
    setError(null);
    try {
      onChange((await p).categories);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
  };
  // No "are you sure": Undo puts the shelf back, even after this sheet has closed.
  const remove = async (c: Category) => {
    setError(null);
    try {
      const { categories, undo } = await deleteCategory(c.id);
      onChange(categories);
      toast(`Deleted the ${c.name} shelf.`, {
        action: {
          label: "Undo",
          run: () =>
            void restoreCategory(undo).then(
              (r) => {
                onChange(r.categories);
                onRestored();
              },
              (e: unknown) => toastError(e instanceof Error ? e.message : "Couldn't undo that."),
            ),
        },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
  };
  return (
    <div className="sheetBackdrop" onClick={onClose}>
      <div ref={dialog} className="sheet shelfSheet" role="dialog" aria-modal="true" aria-label="Shelves" onClick={(e) => e.stopPropagation()}>
        <div className="sheetHandle" aria-hidden="true" />
        <h3>Shelves</h3>
        <p className="muted small">Sort your library onto shelves like Reading, Plan to read or Dropped. A series can be on more than one.</p>
        <ul className="shelfList">
          {cats.map((c) => (
            <li key={c.id}>
              <input
                defaultValue={c.name}
                aria-label={`Rename ${c.name}`}
                maxLength={40}
                onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== c.name && run(renameCategory(c.id, e.target.value))}
              />
              <button type="button" className="iconBtn" aria-label={`Delete ${c.name}`} onClick={() => void remove(c)}><TrashIcon /></button>
            </li>
          ))}
        </ul>
        <form
          className="searchbar"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            void run(createCategory(name)).then(() => setName(""));
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New shelf name" maxLength={40} aria-label="New shelf name" />
          <button type="submit" disabled={!name.trim()}>Add</button>
        </form>
        {cats.length === 0 && (
          <div className="chips">
            {["Reading", "Plan to read", "On hold", "Dropped"].map((n) => (
              <button key={n} type="button" className="chip" onClick={() => run(createCategory(n))}>+ {n}</button>
            ))}
          </div>
        )}
        {error && <p className="bad">{error}</p>}
        <button type="button" className="button" onClick={onClose}>Done</button>
      </div>
    </div>
  );
}
