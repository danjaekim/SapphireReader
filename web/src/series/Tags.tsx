import { type BakaInfo, type SeriesData } from "../api";
import { canonKey } from "../genres";
import { genreHref, mbTagHref, searchHref } from "../route";
import { WEIGHT_LABEL } from "./BakaSheet";

type Toggle = (change: (on: boolean) => boolean) => void;

type BakaTags = NonNullable<BakaInfo["match"]>["tags"];

/** The tag row (source tags, then MangaBaka's) with its Favorites and Primary modes, and the parody/group/character rows. */
export function Tags({ data, genres, facets, baka, bakaExtra, tagsShown, tagsHidden, allTags, setAllTags, starring, setStarring, primarying, setPrimarying, favs, favKeys, toggleFav, isPrimary, togglePrimary }: {
  data: SeriesData;
  /** The source's tags, primary ones first. */
  genres: string[];
  facets: { label: string; values: string[] }[];
  baka: BakaInfo | null;
  /** MangaBaka tags the source doesn't list. */
  bakaExtra: BakaTags;
  /** What shows until "+N more" is opened. */
  tagsShown: { source: string[]; baka: BakaTags };
  tagsHidden: number;
  allTags: boolean;
  setAllTags: (on: boolean) => void;
  starring: boolean;
  setStarring: Toggle;
  primarying: boolean;
  setPrimarying: Toggle;
  favs: string[] | null;
  favKeys: Set<string>;
  toggleFav: (tag: string) => void;
  isPrimary: (tag: string) => boolean;
  togglePrimary: (tag: string) => void;
}) {
  return (
    <>
      {(genres.length > 0 || bakaExtra.length > 0) && (
        <div className="introTags">
          <ul className={`genres ${starring || primarying ? "starring" : ""}`} aria-label="Tags">
            {(starring || primarying ? genres : tagsShown.source).map((g) => {
              const fav = favKeys.has(canonKey(g));
              const prim = isPrimary(g);
              const marks = `${fav ? "fav" : ""} ${prim ? "primary" : ""}`;
              return (
                <li key={g}>
                  {starring ? (
                    <button type="button" className={`tag starTag ${marks}`} aria-pressed={fav} onClick={() => toggleFav(g)}>
                      <span aria-hidden="true">{fav ? "★" : "☆"}</span> {g}
                    </button>
                  ) : primarying ? (
                    <button type="button" className={`tag starTag primaryPick ${marks}`} aria-pressed={prim} onClick={() => togglePrimary(g)}>
                      <span aria-hidden="true">{prim ? "◆" : "◇"}</span> {g}
                    </button>
                  ) : (
                    <a className={`tag ${marks}`} href={genreHref(g, data.manga.id, data.adult)} title={[prim && "Primary tag: Similar matches on it first", fav && "One of your favorite tags"].filter(Boolean).join(". ") || undefined}>
                      {fav && <span aria-hidden="true">★ </span>}
                      {g}
                    </a>
                  )}
                </li>
              );
            })}
            {!starring &&
              (primarying ? bakaExtra : tagsShown.baka).map((t) => {
                const prim = isPrimary(t.name);
                return (
                  <li key={t.path}>
                    {primarying ? (
                      <button type="button" className={`tag starTag primaryPick bakaTag ${t.weight} ${prim ? "primary" : ""}`} aria-pressed={prim} onClick={() => togglePrimary(t.name)}>
                        <span aria-hidden="true">{prim ? "◆" : "◇"}</span> {t.name}
                      </button>
                    ) : (
                      t.id ? (
                        <a className={`tag bakaTag ${t.weight} ${prim ? "primary" : ""}`} href={mbTagHref({ id: t.id, name: t.name }, data.adult || baka?.match?.contentRating === "erotica" || baka?.match?.contentRating === "pornographic")} title={`${t.path} (${WEIGHT_LABEL[t.weight]}, from MangaBaka)${prim ? ". Primary tag" : ""}. Tap for series with this tag.`}>{t.name}</a>
                      ) : (
                        <span className={`tag bakaTag ${t.weight} ${prim ? "primary" : ""}`} title={`${t.path} (${WEIGHT_LABEL[t.weight]}, from MangaBaka)${prim ? ". Primary tag" : ""}`}>{t.name}</span>
                      )
                    )}
                  </li>
                );
              })}
            {!starring && !primarying && tagsHidden > 0 && (
              <li>
                <button type="button" className="tag moreTag" onClick={() => setAllTags(true)}>+{tagsHidden} more</button>
              </li>
            )}
            {!starring && !primarying && allTags && (
              <li>
                <button type="button" className="tag moreTag" onClick={() => setAllTags(false)}>Fewer</button>
              </li>
            )}
            {favs && genres.length > 0 && !primarying && (
              <li>
                <button type="button" className="tag moreTag" onClick={() => setStarring((v) => !v)} title="Favorite tags count strongly toward For you">
                  {starring ? "Done" : <><span aria-hidden="true">☆</span> Favorites</>}
                </button>
              </li>
            )}
            {!starring && (
              <li>
                <button type="button" className="tag moreTag" onClick={() => setPrimarying((v) => !v)} title="Pick the few tags this series is really about; Similar matches on them first">
                  {primarying ? "Done" : <><span aria-hidden="true">◇</span> Primary</>}
                </button>
              </li>
            )}
          </ul>
          {primarying && <p className="tagsNote muted small">Tap the tags this series is really about (up to 8), including parody, group or character names below. Similar matches on them first.</p>}
          {bakaExtra.length > 0 && baka?.match && !starring && !primarying && (
            <p className="tagsNote muted small">
              Outlined tags are from <a href={baka.match.url} target="_blank" rel="noreferrer">MangaBaka</a>
              {baka.match.contentRating && baka.match.contentRating !== "safe" ? ` (rated ${baka.match.contentRating})` : ""}.
            </p>
          )}
        </div>
      )}
      {facets.map((f) => (
        <div key={f.label} className="facet">
          <span className="facetLabel muted small">{f.label}</span>
          <ul className="genres">
            {[...f.values.filter((v) => isPrimary(v)), ...f.values.filter((v) => !isPrimary(v))].map((v) => (
              <li key={v}>
                {primarying && f.label !== "Languages" && f.label !== "Categories" ? (
                  <button type="button" className={`tag starTag primaryPick facetTag ${isPrimary(v) ? "primary" : ""}`} aria-pressed={isPrimary(v)} onClick={() => togglePrimary(v)}>
                    <span aria-hidden="true">{isPrimary(v) ? "◆" : "◇"}</span> {v}
                  </button>
                ) : (
                  <a className={`tag facetTag ${isPrimary(v) ? "primary" : ""}`} href={searchHref(v)} title={`Search for ${v}${isPrimary(v) ? ". Primary tag" : ""}`}>{v}</a>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}
