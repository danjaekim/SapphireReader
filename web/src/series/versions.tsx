import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { type DisplayChoice, type MergedName, mergePreviews, rawThumbnailUrl, setPreferredVersion, setVersion, VERSION_PRESETS } from "../api";
import { tidyTitle } from "../titles";
import { useDialog } from "../useDialog";

/** One merged copy's version label in the Edit sheet, saved when you leave the field; ★ makes it the version to stay on. */
function VersionRow({ listing, where, preferred, parentId, onChanged }: { listing: MergedName; where: string; preferred: string | null; parentId: number; onChanged: () => Promise<void> }) {
  const [text, setText] = useState(listing.version ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(listing.version ?? ""), [listing.version]);
  const isPref = !!listing.version && !!preferred && listing.version.toLowerCase() === preferred.toLowerCase();
  const id = listing.mangaId;
  const save = async () => {
    if (id == null || text.trim() === (listing.version ?? "")) return;
    setBusy(true);
    await setVersion(id, text.trim() || null).catch(() => null);
    await onChanged();
    setBusy(false);
  };
  const star = async () => {
    if (!listing.version) return;
    setBusy(true);
    await setPreferredVersion(parentId, isPref ? null : listing.version).catch(() => null);
    await onChanged();
    setBusy(false);
  };
  return (
    <li className="versionRow">
      <span className="mergeInfo">
        <strong title={listing.title}>{tidyTitle(listing.title)}</strong>
        {where && <span className="muted small">{where}</span>}
      </span>
      {id == null ? (
        <span className="muted small">Merge it again to label it</span>
      ) : (
        <>
          <input
            type="text"
            list="versionPresets"
            value={text}
            placeholder="Version"
            aria-label={`Version of ${listing.title}`}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => void save()}
            onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
          />
          <button type="button" className={`starBtn ${isPref ? "on" : ""}`} disabled={busy || !listing.version} aria-pressed={isPref} title={isPref ? "Preferred version (tap to undo)" : "Prefer this version"} aria-label={isPref ? "Preferred version" : "Prefer this version"} onClick={() => void star()}>
            {isPref ? "★" : "☆"}
          </button>
        </>
      )}
    </li>
  );
}

/** The version of the copy you're looking at, with a quick way to label it and make it the one to stay on. */
export function VersionChip({ mangaId, version, preferred, onChanged }: { mangaId: number; version: string | null; preferred: string | null; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(version ?? "");
  const isPref = !!version && !!preferred && version.toLowerCase() === preferred.toLowerCase();
  const [prefer, setPrefer] = useState(isPref);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setText(version ?? "");
    setPrefer(isPref);
  }, [version, isPref, open]);
  const save = async (label: string | null) => {
    setBusy(true);
    setErr(null);
    try {
      await setVersion(mangaId, label);
      if (label && prefer !== isPref) await setPreferredVersion(mangaId, prefer ? label : null);
      else if (!label && isPref) await setPreferredVersion(mangaId, null);
      await onChanged();
      setOpen(false);
    } catch {
      setErr("Couldn't save that. Try again.");
    } finally {
      setBusy(false);
    }
  };
  if (!open) {
    return (
      <p className="versionLine">
        <span className="muted">Version</span>{" "}
        {version ? <span className={`tag verTag ${isPref ? "pref" : ""}`} title={isPref ? "The version you stay on" : undefined}>{version}</span> : <span className="muted">not labeled</span>}{" "}
        <button type="button" className="linkish" onClick={() => setOpen(true)}>{version ? "Edit" : "Add label"}</button>
      </p>
    );
  }
  return (
    <div className="versionEdit" role="group" aria-label="Version of this copy">
      <div className="chips">
        {VERSION_PRESETS.map((v) => (
          <button key={v} type="button" className={`chip ${text.toLowerCase() === v.toLowerCase() ? "on" : ""}`} onClick={() => setText(v)}>{v}</button>
        ))}
      </div>
      <input type="text" value={text} maxLength={30} placeholder="Or type a label" aria-label="Version label" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save(text.trim() || null)} />
      <label className="versionPref">
        <input type="checkbox" checked={prefer} disabled={!text.trim()} onChange={(e) => setPrefer(e.target.checked)} /> Stay on this version when others are ahead
      </label>
      <div className="versionActions">
        <button type="button" className="button small" disabled={busy || !text.trim()} onClick={() => void save(text.trim())}>Save</button>
        {version && <button type="button" className="button small secondary" disabled={busy} onClick={() => void save(null)}>Remove label</button>}
        <button type="button" className="linkish" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
      </div>
      {err && <p className="bad small">{err}</p>}
    </div>
  );
}

/**
 * Pick, separately, which of a merged series' listings supplies its name, its cover, its description and its tags.
 * Each choice applies as soon as it's tapped.
 */
export function DisplaySheet({ mangaId, listings, preferred, onChange, onVersions, onClose }: { mangaId: number; listings: MergedName[]; preferred: string | null; onChange: (c: DisplayChoice) => Promise<void>; onVersions: () => Promise<void>; onClose: () => void }) {
  const dialog = useDialog(onClose);
  const [previews, setPreviews] = useState<Record<string, { sourceName: string | null; description: string; tags?: string[]; available: boolean }> | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    mergePreviews(mangaId).then(
      (r) => live && setPreviews(Object.fromEntries(r.items.map((i) => [i.key, i]))),
      () => live && setPreviews({}),
    );
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      live = false;
      document.body.style.overflow = prev;
    };
  }, [mangaId]);
  const choose = async (c: DisplayChoice) => {
    setBusy(true);
    await onChange(c);
    setBusy(false);
  };
  const where = (m: MergedName) => previews?.[m.key]?.sourceName ?? (m.own ? "this source" : "");
  const descChosen = listings.some((m) => m.shows?.description);
  const tagsChosen = listings.some((m) => m.shows?.tags);
  // On the body, so it covers the phone's tab bar (the series page is its own layer below it).
  return createPortal(
    <div className="sheetBackdrop" onClick={onClose}>
      <div ref={dialog} className="sheet tall filterSheet mergeSheet" role="dialog" aria-modal="true" aria-label="Name, cover, description and tags" onClick={(e) => e.stopPropagation()}>
        <div className="sheetHandle" aria-hidden="true" />
        <header className="filterSheetHead">
          <h3>Name, cover, description &amp; tags</h3>
          <button type="button" className="iconBtn" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <p className="muted small">Each one can come from a different listing. Chapters and reading progress aren't affected.</p>
        <div className="filterSheetBody displayBody">
          <h4>Versions</h4>
          <p className="muted small versionHelp">Label each copy (Uncensored, Censored…) and star the one to stay on. Sapphire only offers another version when it has chapters yours doesn't.</p>
          <ul className="mergeList versionList">
            {listings.map((m) => (
              <VersionRow key={`v-${m.key}`} listing={m} where={where(m)} preferred={preferred} parentId={mangaId} onChanged={onVersions} />
            ))}
          </ul>
          <datalist id="versionPresets">{VERSION_PRESETS.map((v) => <option key={v} value={v} />)}</datalist>
          <h4>Name</h4>
          <ul className="mergeList pickList" role="radiogroup" aria-label="Name">
            {listings.map((m) => (
              <li key={`n-${m.key}`}>
                <button type="button" role="radio" aria-checked={!!m.shows?.title} disabled={busy} className={`pickRow ${m.shows?.title ? "on" : ""}`} onClick={() => void choose({ title: m.key })}>
                  <span className="pickDot" aria-hidden="true" />
                  <span className="mergeInfo"><strong title={m.title}>{tidyTitle(m.title)}</strong>{where(m) && <span className="muted small">{where(m)}</span>}</span>
                </button>
              </li>
            ))}
          </ul>
          <h4>Cover</h4>
          <ul className="mergeList pickList" role="radiogroup" aria-label="Cover">
            {listings.map((m) => (
              <li key={`c-${m.key}`}>
                <button type="button" role="radio" aria-checked={!!m.shows?.cover} disabled={busy || m.mangaId == null} className={`pickRow ${m.shows?.cover ? "on" : ""}`} onClick={() => void choose({ cover: m.key })}>
                  <span className="pickDot" aria-hidden="true" />
                  {m.mangaId != null ? <img src={rawThumbnailUrl(m.mangaId)} alt="" loading="lazy" width={40} height={58} /> : <span className="pickNoCover muted small">No cover</span>}
                  <span className="mergeInfo"><strong>{tidyTitle(m.title)}</strong>{where(m) && <span className="muted small">{where(m)}</span>}</span>
                </button>
              </li>
            ))}
          </ul>
          <h4>Description</h4>
          <ul className="mergeList pickList" role="radiogroup" aria-label="Description">
            <li>
              <button type="button" role="radio" aria-checked={!descChosen} disabled={busy} className={`pickRow ${!descChosen ? "on" : ""}`} onClick={() => void choose({ description: null })}>
                <span className="pickDot" aria-hidden="true" />
                <span className="mergeInfo"><strong>Each source's own</strong><span className="muted small">Shows the description of the source you opened</span></span>
              </button>
            </li>
            {listings.map((m) => {
              const p = previews?.[m.key];
              const usable = m.mangaId != null && p?.available !== false;
              return (
                <li key={`d-${m.key}`}>
                  <button type="button" role="radio" aria-checked={descChosen && !!m.shows?.description} disabled={busy || !usable} className={`pickRow ${descChosen && m.shows?.description ? "on" : ""}`} onClick={() => void choose({ description: m.key })}>
                    <span className="pickDot" aria-hidden="true" />
                    <span className="mergeInfo">
                      <strong>{where(m) || tidyTitle(m.title)}</strong>
                      <span className="muted small pickSnippet">{previews === null ? "Loading…" : p?.description || (usable ? "No description." : "Couldn't load this one.")}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <h4>Tags</h4>
          <ul className="mergeList pickList" role="radiogroup" aria-label="Tags">
            <li>
              <button type="button" role="radio" aria-checked={!tagsChosen} disabled={busy} className={`pickRow ${!tagsChosen ? "on" : ""}`} onClick={() => void choose({ tags: null })}>
                <span className="pickDot" aria-hidden="true" />
                <span className="mergeInfo"><strong>Each source's own</strong><span className="muted small">Shows the tags of the source you opened</span></span>
              </button>
            </li>
            {listings.map((m) => {
              const p = previews?.[m.key];
              const tags = p?.tags ?? [];
              const on = tagsChosen && !!m.shows?.tags;
              return (
                <li key={`t-${m.key}`}>
                  <button type="button" role="radio" aria-checked={on} disabled={busy || m.mangaId == null || tags.length === 0} className={`pickRow ${on ? "on" : ""}`} onClick={() => void choose({ tags: m.key })}>
                    <span className="pickDot" aria-hidden="true" />
                    <span className="mergeInfo">
                      <strong>{where(m) || tidyTitle(m.title)}{tags.length > 0 && <span className="muted small"> · {tags.length} tag{tags.length === 1 ? "" : "s"}</span>}</strong>
                      <span className="muted small pickSnippet">{previews === null ? "Loading…" : tags.length > 0 ? tags.join(", ") : m.mangaId == null || !p?.available ? "Couldn't load this one." : "No tags."}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>,
    document.body,
  );
}
