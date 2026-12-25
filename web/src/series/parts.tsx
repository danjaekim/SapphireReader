import { useEffect, useRef, useState } from "react";
import { searchHref } from "../route";

export function chapterLabel(c: { name: string; chapterNumber: number }): string {
  return c.chapterNumber >= 0 ? `Ch. ${Number.isInteger(c.chapterNumber) ? c.chapterNumber : c.chapterNumber.toFixed(1)}` : c.name;
}

/** Authors and artists come as one string ("A, B/ C"); each name links to a search for it. */
export function People({ names }: { names: string }) {
  const parts = names.split(/\s*[,/;&]\s*/).map((n) => n.trim()).filter(Boolean);
  return (
    <>
      {parts.map((n, i) => (
        <span key={`${n}${i}`}>
          {i > 0 && ", "}
          <a className="personLink" href={searchHref(n)} title={`Search for ${n}`}>{n}</a>
        </span>
      ))}
    </>
  );
}

/**
 * Other names on one line, with "+N more" at the end of that line. Measures how many fit, so a wide
 * screen shows more of them.
 */
export function AltTitles({ titles, open, onToggle }: { titles: string[]; open: boolean; onToggle: () => void }) {
  const box = useRef<HTMLParagraphElement>(null);
  const [fit, setFit] = useState(titles.length);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const probe = el.querySelector<HTMLElement>(".altProbe");
      if (!probe) return;
      const room = el.clientWidth - 90; // space kept for "+N more"
      const items = [...probe.children] as HTMLElement[];
      let n = 0;
      for (const it of items) {
        if (it.offsetLeft + it.offsetWidth > room && n > 0) break;
        n++;
      }
      // Everything fits without the "+N more" link: use the whole line.
      const last = items[items.length - 1];
      setFit(last && last.offsetLeft + last.offsetWidth <= el.clientWidth ? items.length : Math.max(1, n));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [titles]);
  const shown = open ? titles : titles.slice(0, fit);
  return (
    <p className={`altTitles ${open ? "open" : ""}`} ref={box}>
      <span className="altProbe" aria-hidden="true">
        {titles.map((t, i) => <span key={i}>{i > 0 ? " · " : ""}{t}</span>)}
      </span>
      {shown.join(" · ")}
      {titles.length > fit && (
        <button type="button" className="linkish" onClick={onToggle}>
          {open ? "Show less" : `+${titles.length - fit} more`}
        </button>
      )}
    </p>
  );
}

/** Placeholder shapes in the page's layout while the first answer is on its way. */
export function SeriesSkeleton() {
  return (
    <div className="seriesLayout skeletonPage" aria-busy="true" aria-label="Loading series">
      <div className="seriesLeft">
        <div className="skel skelCover" />
        <div className="skel skelLine" style={{ width: "100%", height: 56 }} />
      </div>
      <div className="seriesRight">
        <div className="skel skelLine" style={{ width: "70%", height: 28 }} />
        <div className="skel skelLine" style={{ width: "40%" }} />
        <div className="skelChips">
          {[60, 80, 54, 72, 66].map((w, i) => <span key={i} className="skel" style={{ width: w }} />)}
        </div>
        <div className="skel skelLine" style={{ width: "95%" }} />
        <div className="skel skelLine" style={{ width: "90%" }} />
        <div className="skel skelLine" style={{ width: "60%" }} />
        <ChapterSkeleton rows={6} />
      </div>
    </div>
  );
}

export function ChapterSkeleton({ rows }: { rows: number }) {
  return (
    <ul className="chapters skelChapters" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i}>
          <span className="skel skelLine" style={{ width: `${30 + ((i * 17) % 25)}%` }} />
          <span className="skel skelLine" style={{ width: 70 }} />
        </li>
      ))}
    </ul>
  );
}
