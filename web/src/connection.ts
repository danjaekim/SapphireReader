import { useEffect, useState } from "react";

/**
 * Whether the NAS can be reached. Any API call that fails to connect (or gets the service worker's
 * offline stand-in, or a proxy's "nothing is running here") marks the app offline; a light ping every 15 seconds, or the browser coming back
 * online, finds the NAS again. While offline the app shows what's saved on this device, and reading
 * progress waits in a queue (see pending below) until the NAS is back.
 */
let offline = false;
const listeners = new Set<(o: boolean) => void>();
let ping: number | undefined;

export const isOffline = () => offline;

export function reportOffline(next: boolean): void {
  if (next === offline) return;
  offline = next;
  listeners.forEach((l) => l(next));
  if (next) startPing();
  else {
    stopPing();
    void flushPending();
  }
}

async function check(): Promise<void> {
  try {
    const r = await fetch("/api/health", { cache: "no-store" });
    if (r.ok && fromSapphire(r)) reportOffline(false);
  } catch {
    // Still offline.
  }
}
function startPing() {
  if (ping === undefined && typeof window !== "undefined") ping = window.setInterval(() => void check(), 15_000);
}
function stopPing() {
  if (ping !== undefined) window.clearInterval(ping);
  ping = undefined;
}
if (typeof window !== "undefined") {
  window.addEventListener("online", () => void check());
  window.addEventListener("offline", () => reportOffline(true));
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && offline && void check());
}

export function useOffline(): boolean {
  const [o, setO] = useState(offline);
  useEffect(() => {
    setO(offline);
    listeners.add(setO);
    return () => void listeners.delete(setO);
  }, []);
  return o;
}

/** fetch for the API: notes whether the NAS answered. */
export async function apiFetch(url: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    reportOffline(true);
    throw new Error("You're offline.");
  }
  reportOffline(res.headers.get("x-sapphire-offline") === "1" || proxyDown(res));
  return res;
}

// ---- Reading progress that hasn't reached the NAS: made while offline, or a save that failed. ----

const QUEUE = "sapphire.pending";
const READ_HERE = "sapphire.readHere";
interface PendingProgress {
  mangaId: number;
  body: { chapterId: number; chapterNumber: number; chapterName: string; pageIndex: number; pageOffset: number; finished?: boolean; pageCount?: number };
  device: string;
}
const load = <T>(key: string, fallback: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T) ?? fallback;
  } catch {
    return fallback;
  }
};
const store = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // Full or blocked: nothing more to do.
  }
};

/** Keeps a progress save for later. Finished chapters are also remembered here so offline lists show them read. */
export function queueProgress(mangaId: number, body: PendingProgress["body"], device: string): void {
  const q = load<PendingProgress[]>(QUEUE, []);
  // Only the newest unfinished save per series matters; finished ones each mark a chapter read.
  // Drop this series' older unfinished place, and a repeat of the same finished chapter; keep other finished ones.
  const kept = q.filter((p) => p.mangaId !== mangaId || (p.body.finished && !(body.finished && p.body.chapterId === body.chapterId)));
  kept.push({ mangaId, body, device });
  store(QUEUE, kept.slice(-500));
  if (body.finished) markReadHere(body.chapterId);
}

export function markReadHere(chapterId: number): void {
  const ids = load<number[]>(READ_HERE, []);
  if (!ids.includes(chapterId)) store(READ_HERE, [...ids, chapterId].slice(-3000));
}
/**
 * The newest place saved on this device that the NAS hasn't got yet (read offline, not sent yet).
 * The series answer from the service worker's saved copy is older than that, so readers use this instead.
 */
export function pendingPlace(mangaId: number): PendingProgress["body"] | null {
  const mine = load<PendingProgress[]>(QUEUE, []).filter((p) => p.mangaId === mangaId);
  return mine.at(-1)?.body ?? null;
}
export const readHere = (): Set<number> => new Set(load<number[]>(READ_HERE, []));
export const pendingCount = (): number => load<PendingProgress[]>(QUEUE, []).length;

/** Whether Sapphire itself answered. A proxy in front of it (Tailscale) has its own error pages while the app restarts. */
const fromSapphire = (res: Response) => res.headers.get("x-sapphire-offline") !== "1" && (res.headers.get("content-type") ?? "").includes("json");
/** A proxy saying the app behind it is down. */
const proxyDown = (res: Response) => res.status >= 502 && res.status <= 504 && !fromSapphire(res);

/** sent; refused for good (a save that can never work); or worth trying again. "down" also means nothing else would get through. */
type Sent = "sent" | "refused" | "later" | "down";
async function put(p: PendingProgress, keepalive = false): Promise<Sent> {
  const res = await fetch(`/api/progress/${p.mangaId}`, {
    method: "PUT",
    keepalive,
    headers: { "content-type": "application/json", ...(p.device ? { "x-sapphire-device": p.device } : {}) },
    body: JSON.stringify(p.body),
  }).catch(() => null);
  if (!res || !fromSapphire(res)) return "down";
  if (res.ok) return "sent";
  return res.status < 500 && res.status !== 408 && res.status !== 429 ? "refused" : "later";
}

const FIRST_RETRY_MS = 5_000;
const LAST_RETRY_MS = 5 * 60_000;
let retryMs = FIRST_RETRY_MS;
let retry: ReturnType<typeof setTimeout> | undefined;
/** Tries the queue again in a while, waiting longer each time. While offline, the ping does this instead. */
function retryLater() {
  if (retry !== undefined || offline) return;
  retry = setTimeout(() => {
    retry = undefined;
    void flushPending();
  }, retryMs);
  retryMs = Math.min(retryMs * 2, LAST_RETRY_MS);
}

let flushing = false;
/** Sends the queued saves, each series' in order. Whatever doesn't arrive stays queued for the next try. */
export async function flushPending(): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  let sent = 0;
  // Series whose save the server couldn't take just now: their later saves wait too, so the order holds.
  const waiting = new Set<number>();
  try {
    for (;;) {
      const p = load<PendingProgress[]>(QUEUE, []).find((x) => !waiting.has(x.mangaId));
      if (!p) break;
      const result = await put(p);
      if (result === "down") break;
      if (result === "later") {
        waiting.add(p.mangaId);
        continue;
      }
      // The queue may have changed while this was on its way.
      const same = JSON.stringify(p);
      store(QUEUE, load<PendingProgress[]>(QUEUE, []).filter((x) => JSON.stringify(x) !== same));
      sent++;
    }
  } finally {
    flushing = false;
  }
  if (pendingCount() > 0) retryLater();
  else retryMs = FIRST_RETRY_MS;
  return sent;
}

const newest = new Map<number, PendingProgress>();
/**
 * Saves your place. It goes straight to the NAS when it can; otherwise it waits in the queue, behind any saves of the
 * same series already there. False when the server refused it for good.
 */
export async function sendProgress(mangaId: number, body: PendingProgress["body"], device: string, keepalive = false): Promise<boolean> {
  const mine: PendingProgress = { mangaId, body, device };
  newest.set(mangaId, mine);
  const queued = load<PendingProgress[]>(QUEUE, []).some((p) => p.mangaId === mangaId);
  if (offline || queued) {
    queueProgress(mangaId, body, device);
    if (!offline) void flushPending();
    return true;
  }
  const result = await put(mine, keepalive);
  if (result === "sent" || result === "refused") return result === "sent";
  const later = newest.get(mangaId)!;
  // You've moved on since: an old place no longer matters, but a finished chapter does (then your newer place again, on top).
  if (later === mine || body.finished) queueProgress(mangaId, body, device);
  if (later !== mine && body.finished) queueProgress(mangaId, later.body, later.device);
  if (result === "down") reportOffline(true);
  retryLater();
  return true;
}

// Saves left over from last time (the app was closed before they could go).
if (typeof window !== "undefined" && pendingCount() > 0) retryLater();
