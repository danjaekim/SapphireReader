import { useCallback, useEffect, useRef, useState } from "react";
import { deviceSend, getJson, send } from "./api";
import { toastError } from "./toast";

interface BackupFile {
  place: "main" | "second";
  name: string;
  at: string;
  bytes: number;
  safety: boolean;
}
interface PlaceStatus {
  lastOk: string | null;
  error: string | null;
  errorAt: string | null;
}
interface BackupList {
  items: BackupFile[];
  status: { main: PlaceStatus; second: PlaceStatus };
  second: { sameDrive: boolean } | null;
  lastRestore: { id: string; from: string; at: string; ok: boolean; error?: string } | null;
  locked: boolean;
}
interface Summary {
  series: number;
  chaptersRead: number;
  lastRead: string | null;
}
/** What Restore was pressed on: a backup from the list, or a file from this device that's been sent over. */
interface Chosen {
  label: string;
  body: { place: string; name: string } | { upload: true };
  backup: Summary;
  now: Summary;
}

const SHOWN = 5;
const when = (at: string) => new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const size = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);
const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const listBackups = () => getJson<BackupList>("/api/backups");

/** Settings: the daily backups, and putting one back. */
export function BackupCard() {
  const [list, setList] = useState<BackupList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  /** What's being looked at or sent right now. */
  const [busy, setBusy] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    listBackups().then(setList, (e: unknown) => setError(message(e, "Couldn't load the backups.")));
  }, []);

  async function look(b: BackupFile) {
    setBusy(b.place + b.name);
    try {
      const body = { place: b.place, name: b.name };
      const r = (await send("POST", "/api/backups/check", body)) as { backup: Summary; now: Summary };
      setChosen({ label: `the backup from ${when(b.at)}`, body, ...r });
    } catch (e) {
      toastError(message(e, "Couldn't open that backup."));
    }
    setBusy(null);
  }

  async function upload(file: File) {
    setBusy("upload");
    try {
      const r = (await deviceSend("/api/backups/upload", file)) as { backup: Summary; now: Summary };
      setChosen({ label: file.name, body: { upload: true }, ...r });
    } catch (e) {
      toastError(message(e, "Couldn't use that file."));
    }
    setBusy(null);
  }

  const items = list?.items ?? [];
  const shown = showAll ? items : items.slice(0, SHOWN);
  const { main, second } = list?.status ?? {};
  return (
    <section className="card">
      <h3>Backup</h3>
      <p className="muted">Sapphire saves a copy of your library and progress every day on the NAS and keeps the last 7. Downloaded chapters aren't included.</p>
      {error && <p className="bad">{error}</p>}
      {main?.error && <p className="bad">The last daily backup failed: {main.error}</p>}
      {list?.second ? (
        second?.error ? (
          <p className="bad">
            The copy to the second place failed: {second.error} {second.lastOk ? `Last good copy: ${when(second.lastOk)}.` : "No copy has been made yet."}
          </p>
        ) : (
          <p className="muted">{second?.lastOk ? `Copied to the second place: ${when(second.lastOk)}.` : "The first copy to the second place is on its way."}</p>
        )
      ) : (
        list && <p className="muted small">Backups are only on the same drive as your library. The README ("Backups") shows how to also keep a copy on another drive.</p>
      )}
      {list?.second?.sameDrive && <p className="bad">The second place is on the same drive as your library, so it won't help if that drive fails.</p>}
      {list?.lastRestore && !list.lastRestore.ok && <p className="bad">The last restore didn't work: {list.lastRestore.error}</p>}
      {list && items.length === 0 && <p className="muted">No backups yet. The first one is made within a minute of starting.</p>}
      {items.length > 0 && (
        <ul className="extList backupList">
          {shown.map((b) => (
            <li key={b.place + b.name} className="extRow">
              <span className="info">
                {when(b.at)}
                <span className="muted small backupNote">
                  {size(b.bytes)}
                  {b.safety ? " · saved before a restore" : ""}
                  {b.place === "second" ? " · second place" : ""}
                </span>
              </span>
              {!list!.locked && (
                <button type="button" className="linkish" disabled={busy !== null} onClick={() => look(b)} aria-label={`Restore the backup from ${when(b.at)}${b.place === "second" ? " (second place)" : ""}`}>
                  {busy === b.place + b.name ? "Checking…" : "Restore"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {items.length > SHOWN && (
        <p>
          <button type="button" className="linkish" onClick={() => setShowAll((v) => !v)}>{showAll ? "Show fewer" : `Show all ${items.length}`}</button>
        </p>
      )}
      {list?.locked ? (
        <p className="muted">Unlock with your PIN (the menu's Debug mode) to download or restore a backup.</p>
      ) : (
        <div className="backupActions">
          <a className="button small" href="/api/backup" download>Download backup</a>
          <button type="button" className="button small secondary" disabled={busy !== null || !list} onClick={() => picker.current?.click()}>
            {busy === "upload" ? "Checking…" : "Restore from a file"}
          </button>
          <input
            ref={picker}
            type="file"
            accept=".db,application/octet-stream"
            hidden
            aria-label="Backup file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void upload(file);
            }}
          />
        </div>
      )}
      {chosen && <RestoreSheet chosen={chosen} onClose={() => setChosen(null)} />}
    </section>
  );
}

const contents = (s: Summary) =>
  `${s.series.toLocaleString()} series, ${s.chaptersRead.toLocaleString()} chapters read${s.lastRead ? `, last reading ${when(s.lastRead)}` : ""}`;

/**
 * Waits until Sapphire is back and says how this restore went; null after a quarter of an hour. It asks with plain
 * fetch on purpose: apiFetch would report the restart as "offline", which swaps the page out from under the sheet.
 */
async function restored(id: string, onSlow: () => void): Promise<BackupList["lastRestore"]> {
  const start = Date.now();
  let slow = false;
  while (Date.now() - start < 15 * 60_000) {
    await new Promise((r) => setTimeout(r, 1500));
    const last = await fetch("/api/backups", { cache: "no-store" }).then(async (r) => (r.ok ? ((await r.json()) as BackupList).lastRestore : null), () => null);
    if (last?.id === id) return last;
    if (!slow && Date.now() - start > 2 * 60_000) {
      slow = true;
      onSlow();
    }
  }
  return null;
}

/** Asks once, in plain words, then restores and waits for Sapphire to come back. */
function RestoreSheet({ chosen, onClose }: { chosen: Chosen; onClose: () => void }) {
  const [state, setState] = useState<"ask" | "working" | "slow">("ask");
  const working = state !== "ask";
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  const close = useCallback(() => !working && onClose(), [working, onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  async function restore() {
    setState("working");
    let id: string;
    try {
      ({ id } = (await send("POST", "/api/backups/restore", chosen.body)) as { id: string });
    } catch (e) {
      toastError(message(e, "The restore didn't start."));
      onClose();
      return;
    }
    const last = await restored(id, () => setState("slow"));
    if (last?.ok) return void window.location.reload(); // everything on screen came from the old library
    if (last) {
      toastError(last.error ?? "The restore didn't work. Your library is as it was.");
      onClose();
    }
  }

  return (
    <div className="sheetBackdrop" onClick={close}>
      <div className="sheet restoreSheet" role="dialog" aria-modal="true" aria-label="Restore a backup" onClick={(e) => e.stopPropagation()}>
        <div className="sheetHandle" aria-hidden="true" />
        <h3>Restore {chosen.label}?</h3>
        {working ? (
          <p role="status">
            {state === "slow"
              ? "This is taking longer than it should. If Sapphire doesn't come back, start its container from the NAS's Docker app; your previous library is kept."
              : "Restoring. Sapphire restarts and this page reloads by itself, usually within a minute."}
          </p>
        ) : (
          <>
            <dl className="restoreFacts">
              <dt>In the backup</dt>
              <dd>{contents(chosen.backup)}</dd>
              <dt>Now</dt>
              <dd>{contents(chosen.now)}</dd>
            </dl>
            <p>Your library, reading progress and settings go back to how they were in the backup. Anything since then is lost, on every device.</p>
            <p className="muted small">A copy of how things are now is saved first, so you can undo this from the same list. Your PIN and downloaded chapters stay as they are, and Debug mode locks again.</p>
            <div className="sheetActions">
              <button type="button" className="button secondary" ref={cancel} onClick={onClose}>Cancel</button>
              <button type="button" className="button" onClick={() => void restore()}>Replace my library with this backup</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
