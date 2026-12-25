import { useEffect, useState } from "react";
import { tidyTitle } from "./titles";
import { toast, toastError } from "./toast";
import { acceptSwitch, dismissSwitch, switchOffers, thumbnailUrl, updatesFeed, type SwitchOffer, type UpdateRow } from "./api";
import { useLibraryCheck } from "./libraryCheck";
import { setUpdatesCount } from "./updatesCount";
import { navigate, readHref, seriesHref } from "./route";
import { ago, chapterText } from "./util";

/** New chapters found in your library, newest first. */
export function Updates() {
  const [items, setItems] = useState<UpdateRow[] | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    updatesFeed().then(
      (r) => {
        setItems(r.items);
        setUpdatesCount(r.items.length);
        setChecked(r.lastCheckedAt);
      },
      (e: unknown) => setError(e instanceof Error ? e.message : "Couldn't load updates."),
    );
  const phone = usePhone();
  const [offers, setOffers] = useState<SwitchOffer[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const loadOffers = () => switchOffers().then(setOffers, () => {});
  useEffect(() => {
    void load();
    void loadOffers();
  }, []);

  async function move(o: SwitchOffer) {
    setBusy(o.mangaId);
    try {
      const { mangaId } = await acceptSwitch(o.mangaId);
      navigate(seriesHref(mangaId));
      toast(`Moved to ${o.toSourceName ?? "the other source"}${o.toVersion ? ` (${o.toVersion})` : ""}. Your place came along.`);
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Couldn't move it.");
      setBusy(null);
    }
  }
  async function notNow(o: SwitchOffer) {
    setOffers((list) => list.filter((x) => x.mangaId !== o.mangaId));
    // A dismissed move can bring that series' own row back.
    await dismissSwitch(o.mangaId).then(load, () => loadOffers());
  }

  const check = useLibraryCheck(() => {
    void load();
    void loadOffers();
  });

  return (
    <section>
      <p className="muted updatesHead">
        New chapters for series in your library. Last checked {ago(checked)}.{" "}
        <button type="button" className="linkish" onClick={check.start} disabled={check.pressed}>
          {check.label ?? "Check now"}
        </button>
      </p>
      {offers.length > 0 && (
        <ul className="feed offers" aria-label="Sources that are further ahead">
          {offers.map((o) => (
            <li key={o.mangaId} className="feedRow offerRow">
              <img src={thumbnailUrl(o.mangaId, "small")} alt="" width={44} height={60} loading="lazy" />
              <div className="info">
                {o.kind === "back" ? (
                  <>
                    <strong>Back to {o.toVersion ?? "your preferred version"} for {tidyTitle(o.title)}?</strong>
                    <div className="muted small">
                      {o.toSourceName ?? "Another source"} ({o.toVersion ?? "preferred"}) has caught up, with up to {chapterText(o.toLatest)}. Your place and read chapters come along.
                    </div>
                  </>
                ) : o.kind === "other-version" ? (
                  <>
                    <strong>Continue {tidyTitle(o.title)} in the {o.toVersion ?? "other"} version?</strong>
                    <div className="muted small">
                      Chapters after {chapterText(o.fromLatest)} are only out in the {o.toVersion ?? "other"} version so far ({o.toSourceName ?? "another source"}, up to {chapterText(o.toLatest)}).
                      {" "}Your place comes along, and Sapphire offers to move you back once {o.fromVersion ?? "your version"} catches up.
                    </div>
                  </>
                ) : (
                  <>
                    <strong>Move {tidyTitle(o.title)} to {o.toSourceName ?? "another source"}?</strong>
                    <div className="muted small">
                      It has up to {chapterText(o.toLatest)}; {o.fromSourceName ?? "your current source"} stops at {chapterText(o.fromLatest)}. Your place and read chapters come along.
                    </div>
                  </>
                )}
                <div className="offerActions">
                  <button type="button" className="button small" disabled={busy !== null} onClick={() => void move(o)}>
                    {busy === o.mangaId ? "Moving…" : "Move"}
                  </button>
                  <button type="button" className="button small secondary" disabled={busy !== null} onClick={() => void notNow(o)}>Not now</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="bad">{error}</p>}
      {items && items.length === 0 && <p className="muted">Nothing new yet. Sapphire checks your library every few hours.</p>}
      <ul className="feed">
        {(items ?? []).map((u, i) => (
          <Row key={`${u.mangaId}-${i}`} u={u} phone={phone} />
        ))}
      </ul>
    </section>
  );
}

const PHONE = "(max-width: 720px)";
function usePhone(): boolean {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE);
    const change = () => setPhone(query.matches);
    query.addEventListener("change", change);
    change();
    return () => query.removeEventListener("change", change);
  }, []);
  return phone;
}

/** One series with new chapters. On a phone the whole row opens it, so twice as many fit; desktop has an Open button. */
function Row({ u, phone }: { u: UpdateRow; phone: boolean }) {
  const open = u.openChapterId ? readHref(u.mangaId, u.openChapterId) : seriesHref(u.mangaId);
  const hint = u.openChapterId ? "Opens the next chapter you haven't read" : undefined;
  const title = tidyTitle(u.title);
  const body = (
    <>
      <img src={thumbnailUrl(u.mangaId, "small")} alt="" width={44} height={60} loading="lazy" />
      <div className="info">
        {phone ? <span className="libTitle">{title}</span> : <a href={seriesHref(u.mangaId)} className="libTitle">{title}</a>}
        <span> · {chapterText(u.latestNumber)}</span>
        {(u.unread ?? 1) > 1 && <span className="tag caughtTag">{u.unread} unread</span>}
        <div className="muted small">
          {u.sourceName ?? "source"} · {ago(u.detectedAt)}
          {u.elsewhere && !u.onYourSource ? (
            <span className="tag caughtTag">not on your source yet</span>
          ) : u.elsewhere ? (
            <span className="tag caughtTag">now on your source</span>
          ) : (
            u.caughtUp && <span className="tag caughtTag">you were caught up</span>
          )}
        </div>
      </div>
    </>
  );
  return phone ? (
    <li>
      <a className="feedRow updateRow" href={open} title={hint}>{body}</a>
    </li>
  ) : (
    <li className="feedRow">
      {body}
      <a className="button small" href={open} title={hint}>Open</a>
    </li>
  );
}
