import { useEffect, useState, type ReactNode } from "react";
import { READING_STATES, type FilterChoice, type LibraryFilters, type ReadingState } from "./libraryFilter";

/** The Library's filters: tags, sources and reading state, with a removable chip for each one in use. */
export function LibraryFilterBar({
  filters,
  choices,
  onChange,
  extra,
}: {
  filters: LibraryFilters;
  choices: { sources: FilterChoice[]; tags: FilterChoice[] };
  onChange: (f: LibraryFilters) => void;
  /** More controls at the end of the row. */
  extra?: ReactNode;
}) {
  const [sheet, setSheet] = useState<"tags" | "sources" | null>(null);
  const chosen = (kind: "tags" | "sources") => choices[kind].filter((c) => filters[kind].includes(c.id));
  const chips = [...chosen("tags").map((c) => ({ ...c, kind: "tags" as const })), ...chosen("sources").map((c) => ({ ...c, kind: "sources" as const }))];
  return (
    <div className="libFilters">
      <div className="filterControls">
        {choices.tags.length > 0 && (
          <button type="button" className={`filterBtn ${filters.tags.length ? "on" : ""}`} onClick={() => setSheet("tags")} aria-haspopup="dialog">
            {filters.tags.length ? `Tags · ${filters.tags.length}` : "Tags"}
          </button>
        )}
        {choices.sources.length > 1 && (
          <button type="button" className={`filterBtn ${filters.sources.length ? "on" : ""}`} onClick={() => setSheet("sources")} aria-haspopup="dialog">
            {filters.sources.length ? `Sources · ${filters.sources.length}` : "Sources"}
          </button>
        )}
        <label className="filterSort libState">
          <select
            className={filters.state ? "on" : ""}
            value={filters.state ?? ""}
            onChange={(e) => onChange({ ...filters, state: (e.target.value || null) as ReadingState | null })}
            aria-label="Reading state"
          >
            <option value="">Read or not</option>
            {READING_STATES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
        {extra}
      </div>
      {(chips.length > 0 || filters.state) && (
        <div className="appliedRow" aria-label="Filters in use">
          {chips.map((c) => (
            <span key={`${c.kind}-${c.id}`} className="appliedChip">
              <span>{c.label}</span>
              <button type="button" aria-label={`Remove ${c.label}`} onClick={() => onChange({ ...filters, [c.kind]: filters[c.kind].filter((id) => id !== c.id) })}>×</button>
            </span>
          ))}
          {filters.state && (
            <span className="appliedChip">
              <span>{READING_STATES.find((s) => s.id === filters.state)!.label}</span>
              <button type="button" aria-label="Stop filtering by reading state" onClick={() => onChange({ ...filters, state: null })}>×</button>
            </span>
          )}
          <button type="button" className="linkish clearAll" onClick={() => onChange({ sources: [], tags: [], state: null })}>Clear all</button>
        </div>
      )}
      {sheet && (
        <ChoiceSheet
          key={sheet}
          title={sheet === "tags" ? "Tags" : "Sources"}
          hint={sheet === "tags" ? "Shows series that have every tag you pick." : "Shows series from any source you pick."}
          choices={choices[sheet]}
          selected={filters[sheet]}
          onClose={() => setSheet(null)}
          onApply={(ids) => {
            setSheet(null);
            onChange({ ...filters, [sheet]: ids });
          }}
        />
      )}
    </div>
  );
}

/** Pick any number of tags or sources; the list changes once you tap Show results. */
function ChoiceSheet({ title, hint, choices, selected, onApply, onClose }: { title: string; hint: string; choices: FilterChoice[]; selected: string[]; onApply: (ids: string[]) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(selected);
  const [find, setFind] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);
  const needle = find.trim().toLowerCase();
  const shown = choices.filter((c) => draft.includes(c.id) || c.label.toLowerCase().includes(needle));
  const long = choices.length > 12;
  return (
    <div className="sheetBackdrop" onClick={onClose}>
      <div className={`sheet filterSheet ${long ? "tall" : "sourceSheet"}`} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheetHandle" aria-hidden="true" />
        <header className="filterSheetHead">
          <h3>{title}</h3>
          <button type="button" className="iconBtn" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <p className="muted small">{hint}</p>
        {long && <input className="filterSheetFind" type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Find in ${title.toLowerCase()}`} aria-label={`Find in ${title.toLowerCase()}`} />}
        <div className="filterSheetBody">
          <div className="tagOpts">
            {shown.map((c) => {
              const on = draft.includes(c.id);
              return (
                <button key={c.id} type="button" className={`tagOpt ${on ? "on" : ""}`} aria-pressed={on} onClick={() => setDraft((d) => (on ? d.filter((x) => x !== c.id) : [...d, c.id]))}>
                  {on && <span aria-hidden="true">✓ </span>}
                  {c.label} <span className="chipCount">{c.count}</span>
                </button>
              );
            })}
          </div>
          {shown.length === 0 && <p className="muted">Nothing matches.</p>}
        </div>
        <footer className="filterSheetFoot">
          <button type="button" className="button secondary" onClick={() => setDraft([])} disabled={draft.length === 0}>Reset</button>
          <button type="button" className="button" onClick={() => onApply(draft)}>Show results</button>
        </footer>
      </div>
    </div>
  );
}
