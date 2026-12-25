import { useEffect, useRef, useState } from "react";
import { scrollRate } from "./readerSettings";

/** How long the bottom has to be reached for before auto-scroll gives up (the next chapter may be on its way). */
const END_WAIT = 1500;
/** Your own scrolling, tapping and keys pause it, except on the reader's controls. */
const CONTROLS = ".readerBar, .sheet";

/**
 * Scrolls the page by itself while `playing`. Any touch, wheel, click or scroll key pauses it, as does leaving the
 * app; it stops at the bottom, waits for pages that haven't loaded, and keeps the screen awake meanwhile.
 * It only ever starts when you press play, so "reduce motion" needs no special case.
 */
export function useAutoScroll(speed: number) {
  const [playing, setPlaying] = useState(false);
  const rate = useRef(0);
  rate.current = scrollRate(speed);

  useEffect(() => {
    if (!playing) return;
    const stop = () => setPlaying(false);
    let frame = 0;
    let last = performance.now();
    let part = 0;
    let atBottom = 0;
    const step = (now: number) => {
      frame = requestAnimationFrame(step);
      // A slow frame doesn't turn into a jump.
      const passed = Math.min(100, now - last);
      last = now;
      const missing = [...document.querySelectorAll(".strip img.pending")].some((img) => {
        const r = img.getBoundingClientRect();
        return r.top < window.innerHeight * 0.6 && r.bottom > 0;
      });
      if (missing) return;
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
        atBottom += passed;
        if (atBottom >= END_WAIT) stop();
        return;
      }
      atBottom = 0;
      part += (rate.current * passed) / 1000;
      const whole = Math.floor(part);
      if (whole > 0) {
        part -= whole;
        window.scrollBy(0, whole);
      }
    };
    frame = requestAnimationFrame(step);

    const byHand = (e: Event) => !(e.target as HTMLElement).closest?.(CONTROLS) && stop();
    const onKey = (e: KeyboardEvent) => [" ", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", "Escape"].includes(e.key) && byHand(e);
    const onHide = () => document.visibilityState === "hidden" && stop();
    window.addEventListener("wheel", byHand, { passive: true });
    window.addEventListener("touchstart", byHand, { passive: true });
    window.addEventListener("mousedown", byHand);
    window.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onHide);

    let over = false;
    let lock: WakeLockSentinel | null = null;
    navigator.wakeLock?.request("screen").then(
      (l) => (over ? void l.release() : (lock = l)),
      () => {},
    );
    return () => {
      over = true;
      cancelAnimationFrame(frame);
      window.removeEventListener("wheel", byHand);
      window.removeEventListener("touchstart", byHand);
      window.removeEventListener("mousedown", byHand);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onHide);
      lock?.release().catch(() => {});
    };
  }, [playing]);

  return [playing, setPlaying] as const;
}
