import { useEffect, useRef, useState } from "react";
import { type Collection, seriesCollection, thumbnailUrl } from "../api";
import { entryLabel, partsOf } from "../collections";
import { collectionHref, seriesHref } from "../route";
import { tidyTitle } from "../titles";

/** The last answer per series this tab has seen, so going back to one shows its strip at once. */
const seen = new Map<number, Collection>();

/** The collection a doujin belongs to. `on` once the page is up, for an 18+ series while 18+ mode is on. */
export function useCollection(mangaId: number, on: boolean): Collection | null {
  const [got, setGot] = useState<{ mangaId: number; collection: Collection | null } | null>(null);
  useEffect(() => {
    if (!on) return;
    let stale = false;
    seriesCollection(mangaId).then(
      ({ collection }) => {
        if (collection) seen.set(mangaId, collection);
        else seen.delete(mangaId);
        if (!stale) setGot({ mangaId, collection });
      },
      () => undefined,
    );
    return () => {
      stale = true;
    };
  }, [mangaId, on]);
  if (!on) return null;
  return got?.mangaId === mangaId ? got.collection : (seen.get(mangaId) ?? null);
}

/** Every entry of this doujin's series in order, with the one you're on marked. */
export function CollectionStrip({ collection: c }: { collection: Collection }) {
  const row = useRef<HTMLUListElement>(null);
  const here = c.current !== null ? c.entries[c.current] : undefined;
  // Later parts would start out of sight on a phone: bring the one you're on into view, with the one before it.
  useEffect(() => {
    const el = row.current;
    const at = el?.querySelector<HTMLElement>("[aria-current]");
    if (el && at) el.scrollLeft = Math.max(0, at.offsetLeft - el.offsetLeft - at.offsetWidth - 24);
  }, [c.id, c.current]);
  const parts = partsOf(c.entries);
  const at = here ? parts.indexOf(here) : -1;
  return (
    <section className="card collectionStrip" aria-label="Collection">
      <header>
        <h3>
          Collection <small>{at >= 0 ? `${at + 1} of ${parts.length}` : `${parts.length} ${parts.length === 1 ? "part" : "parts"}`}</small>
        </h3>
        <a className="linkish" href={collectionHref(c.id)}>View all</a>
      </header>
      <ul ref={row}>
        {c.entries.map((e, i) => {
          const current = i === c.current;
          const inside = (
            <>
              <span className="stripCover">
                <img src={thumbnailUrl(e.mangaId)} alt="" loading="lazy" width={96} height={144} />
                {e.read && <span className="readTick" aria-hidden="true">✓</span>}
              </span>
              <strong>{entryLabel(e)}</strong>
              <span className={current || i === c.next ? "accent" : "muted"}>{current ? "You're here" : i === c.next ? "Next" : e.read ? "Read" : "Unread"}</span>
            </>
          );
          return (
            <li key={e.mangaId}>
              {current ? <span aria-current="true">{inside}</span> : <a href={seriesHref(e.mangaId)} title={tidyTitle(e.title)}>{inside}</a>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
