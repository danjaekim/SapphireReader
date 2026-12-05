import { Loading } from "./Loading";
import { tidyTitle } from "./titles";
import { useEffect, useState } from "react";
import { likes, setLiked, thumbnailUrl, type LikedItem } from "./api";
import { seriesHref } from "./route";
import { chapterText } from "./util";
import { bestRating, useRating } from "./shared";
import { toast, toastError } from "./toast";

type Tab = "all" | "safe" | "adult";

function Card({ item, onUnlike }: { item: LikedItem; onUnlike: () => void }) {
  const rating = bestRating(useRating(item.title));
  const p = item.progress;
  return (
    <li className="gridCard">
      <a href={seriesHref(item.mangaId)} className="gridCover">
        <img src={thumbnailUrl(item.mangaId)} alt="" loading="lazy" />
        {rating && <span className="badge score" title={`${rating.source} rating`}>★ {rating.value.toFixed(1)}</span>}
      </a>
      <button type="button" className="unlikeBtn" onClick={onUnlike} aria-label={`Unlike ${tidyTitle(item.title)}`} title="Liked (tap to undo)">♥</button>
      <a href={seriesHref(item.mangaId)} className="gridTitle" title={item.title}>{tidyTitle(item.title)}</a>
      <span className="muted gridMeta">
        {p ? (p.chapterNumber >= 0 ? chapterText(p.chapterNumber) : p.chapterName) : "not started"}
        {item.inLibrary ? " · In library" : ""}
        {item.sourceName ? ` · ${item.sourceName}` : ""}
      </span>
    </li>
  );
}

/** Every series you ♥'d, in the library or not; 18+ ones get their own tab while 18+ mode is on. */
export function Liked({ adultOn }: { adultOn: boolean }) {
  const [items, setItems] = useState<LikedItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [filter, setFilter] = useState("");

  useEffect(() => {
    likes().then((r) => setItems(r.items), (e: unknown) => setError(e instanceof Error ? e.message : "Couldn't load liked series."));
  }, []);

  async function unlike(item: LikedItem) {
    setItems((list) => list?.filter((i) => i.mangaId !== item.mangaId) ?? null);
    try {
      await setLiked(item.mangaId, false);
      toast(`Unliked ${tidyTitle(item.title)}.`, {
        action: {
          label: "Undo",
          run: () => void setLiked(item.mangaId, true).then(() => setItems((list) => (list ? [item, ...list] : list))),
        },
      });
    } catch {
      setItems((list) => (list ? [item, ...list] : list));
      toastError("Couldn't unlike that. Try again.");
    }
  }

  if (error) return <p className="bad">{error}</p>;
  if (!items) return <Loading label="Loading liked series…" />;
  const hasAdult = adultOn && items.some((i) => i.adult);
  const current: Tab = hasAdult ? tab : "all";
  const needle = filter.trim().toLowerCase();
  const shown = items.filter(
    (i) => (current === "all" || (current === "adult") === i.adult) && (!needle || i.title.toLowerCase().includes(needle) || tidyTitle(i.title).toLowerCase().includes(needle)),
  );
  const count = (t: Tab) => items.filter((i) => t === "all" || (t === "adult") === i.adult).length;
  return (
    <>
      {hasAdult && (
        <div className="tabRow libTabs" role="tablist" aria-label="Which liked series">
          {(
            [
              ["all", "All"],
              ["safe", "Not 18+"],
              ["adult", "18+"],
            ] as [Tab, string][]
          ).map(([t, label]) => (
            <button key={t} type="button" role="tab" aria-selected={current === t} className={`chip ${current === t ? "on" : ""}`} onClick={() => setTab(t)}>
              {label} <span className="muted">{count(t)}</span>
            </button>
          ))}
        </div>
      )}
      {items.length > 0 && (
        <div className="toolbar">
          <input type="search" className="jump" placeholder="Filter liked" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter liked series by title" />
        </div>
      )}
      {items.length === 0 ? (
        <p className="muted">Nothing liked yet. Tap ♡ Like on a series page and it shows up here.</p>
      ) : shown.length === 0 ? (
        <p className="muted">{needle ? `Nothing here matches "${filter}".` : "Nothing liked here yet."}</p>
      ) : (
        <ul className="grid likedGrid">{shown.map((i) => <Card key={i.mangaId} item={i} onUnlike={() => void unlike(i)} />)}</ul>
      )}
    </>
  );
}
