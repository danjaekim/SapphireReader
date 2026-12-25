import { useEffect, useRef, useState } from "react";
import { type CompareSide } from "../Merges";
import { dismissMerge, groupOpenId, type SameSeries, type SeriesData, type SeriesGroup, type SimilarResult, thumbnailUrl } from "../api";
import { tidyTitle } from "../titles";

/**
 * Similar series fill whole rows only: as many columns as fit, at most two rows, and never a
 * half-empty last row. If there aren't enough for one full row, it shows what there is.
 */
export function SimilarGrid({ groups }: { groups: SeriesGroup[] }) {
  const ref = useRef<HTMLUListElement | null>(null);
  const [cols, setCols] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const tracks = getComputedStyle(el).gridTemplateColumns.split(" ").filter((t) => t && t !== "0px").length;
      setCols(tracks);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const rows = cols > 0 ? Math.min(2, Math.floor(groups.length / cols)) : 0;
  const shown = cols === 0 ? groups.slice(0, 8) : rows === 0 ? groups : groups.slice(0, rows * cols);
  return (
              <ul className="similar" ref={ref}>
                {shown.map((g) => (
                  <li key={g.key}>
                    <a href={`#/series/${groupOpenId(g)}`} title={g.title}>
                      <img src={thumbnailUrl(g.cover ?? g.hits[0].mangaId)} alt="" loading="lazy" width={120} height={174} />
                      <span className="simTitle">{tidyTitle(g.title)}</span>
                    </a>
                  </li>
                ))}
              </ul>
  );
}

/** Listings that look like this same series: offered as a merge instead of a recommendation. */
export function SameSeriesCard({ mangaId, data, sameSeries, setSameSeries, setComparing }: {
  mangaId: number;
  data: SeriesData;
  sameSeries: SameSeries[];
  setSameSeries: (change: (list: SameSeries[]) => SameSeries[]) => void;
  setComparing: (pair: [CompareSide, CompareSide]) => void;
}) {
  return (
    <div className="card sameSeriesCard">
      <h3>Same series, another listing?</h3>
      <p className="muted small">These look like {tidyTitle(data.manga.title)} under a slightly different name. Merge them to keep one series with all its sources.</p>
      <ul className="mergeList">
        {sameSeries.map((x) => (
          <li key={x.mangaId}>
            <img src={thumbnailUrl(x.mangaId, "small")} alt="" loading="lazy" width={40} height={58} />
            <span className="mergeInfo">
              <a href={`#/series/${x.mangaId}`}><strong>{tidyTitle(x.title)}</strong></a>
              <span className="muted small">
                {x.sourceName}
                {x.label && <span className="tag verTag">{x.label}</span>}
              </span>
            </span>
            <span className="manageActions">
              <button
                type="button"
                className="button small"
                onClick={() =>
                  setComparing([
                    { mangaId, title: data.sourceTitle ?? data.manga.title, sourceName: data.manga.sourceName ?? null, label: data.version ?? x.selfLabel },
                    { mangaId: x.mangaId, title: x.title, sourceName: x.sourceName, label: x.label },
                  ])
                }
              >
                Compare &amp; merge
              </button>
              <button
                type="button"
                className="button small secondary"
                onClick={() => {
                  setSameSeries((l) => l.filter((y) => y.mangaId !== x.mangaId));
                  dismissMerge({ a: data.sourceTitle ?? data.manga.title, b: x.title }).catch(() => undefined);
                }}
              >
                Not the same
              </button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Similar series (placeholders while `groups` is null), then the rows sharing its parody, group or character. */
export function SimilarSection({ similarGroups, primaryInfo, basedOn, subsetTry, setSubsetTry, facetRows }: {
  similarGroups: SeriesGroup[] | null;
  primaryInfo: SimilarResult["primary"];
  basedOn: string[];
  /** A smaller set of primary tags being tried out. */
  subsetTry: string[] | null;
  setSubsetTry: (tags: string[] | null) => void;
  facetRows: NonNullable<SimilarResult["facetRows"]>;
}) {
  return (
    <>
      {similarGroups === null && (
        <div className="card similarCard" aria-busy="true">
          <h3>Similar series</h3>
          <p className="muted small">Finding similar series…</p>
          <div className="skelGrid">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i}>
                <div className="skel skelCard" />
                <div className="skel skelLine" style={{ width: "80%" }} />
              </div>
            ))}
          </div>
        </div>
      )}
      {similarGroups && (similarGroups.length > 0 || primaryInfo) && (
        <div className="card similarCard">
          <h3>Similar series</h3>
          {primaryInfo ? (
            <div className="primaryNote muted small">
              {primaryInfo.matchedAll ? (
                <p>Matched on {subsetTry ? "" : "your primary tags: "}{basedOn.join(", ")}.</p>
              ) : (
                <p>
                  Nothing on your sources has all of {primaryInfo.tags.join(", ")}.
                  {primaryInfo.subsets.length > 0 ? ` Showing series with ${primaryInfo.subsets[0].tags.join(", ")}.` : " Showing the usual matches instead."}
                </p>
              )}
              {(primaryInfo.subsets.length > 1 || subsetTry) && (
                <div className="chips subsetChips" aria-label="Try fewer primary tags">
                  {subsetTry && (
                    <button type="button" className="chip small" onClick={() => setSubsetTry(null)}>All primary tags</button>
                  )}
                  {primaryInfo.subsets.slice(subsetTry ? 0 : 1).map((x) => (
                    <button key={x.tags.join("|")} type="button" className="chip small" onClick={() => setSubsetTry(x.tags)} title={`${x.groups.length} found`}>
                      {x.tags.join(" + ")}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            basedOn.length > 0 && <p className="muted small">Matched mostly on {basedOn.join(", ")}.</p>
          )}
          {similarGroups.length > 0 ? <SimilarGrid groups={similarGroups} /> : <p className="muted small">Nothing found.</p>}
        </div>
      )}
      {facetRows.map((r) => (
        <div key={`${r.label}|${r.value}`} className="card similarCard facetRow">
          <h3>
            {r.label}: <em>{r.value}</em>
          </h3>
          <SimilarGrid groups={r.groups} />
        </div>
      ))}
    </>
  );
}
