/**
 * Keyboard use for every pop-up: focus moves into it when it opens, Tab stays inside, Escape closes the one on
 * top, and focus goes back to what opened it. Put the returned ref on the element with role="dialog".
 */
import { useCallback, useRef } from "react";

const open: { node: HTMLElement; close: () => void }[] = [];
/** What opened a dialog that has just closed, for one that takes its place in the same moment. */
let handOver: HTMLElement | null = null;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/** The dialog's controls, then any on a message at the bottom of the screen (its Undo must stay reachable). */
const controls = (node: HTMLElement) =>
  [node, ...document.querySelectorAll<HTMLElement>(".toaster")].flatMap((n) => [...n.querySelectorAll<HTMLElement>(FOCUSABLE)]).filter((el) => el.getClientRects().length > 0);

/** Focusing one of these on a phone or tablet brings up the keyboard. */
const typing = (el: Element) => el.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="file"])');

const focus = (el: HTMLElement) => el.focus({ preventScroll: true });

function onKey(e: KeyboardEvent) {
  const top = open.at(-1);
  if (!top || e.isComposing) return;
  if (e.key === "Escape") {
    // Only this dialog hears it: the reader must not also leave, nor the page clear its selection.
    e.preventDefault();
    e.stopImmediatePropagation();
    // A field that saves when you leave it gets to do that first.
    const at = document.activeElement;
    if (at instanceof HTMLElement && at !== top.node && top.node.contains(at)) at.blur();
    top.close();
  } else if (e.key === "Tab") {
    e.preventDefault();
    const list = controls(top.node);
    if (list.length === 0) return focus(top.node);
    const at = list.indexOf(document.activeElement as HTMLElement);
    focus(list[at < 0 ? (e.shiftKey ? list.length - 1 : 0) : (at + (e.shiftKey ? list.length - 1 : 1)) % list.length]);
  }
}

function enter(node: HTMLElement, close: () => void): () => void {
  const active = document.activeElement;
  const opener = active instanceof HTMLElement && active !== document.body && !node.contains(active) ? active : handOver;
  const entry = { node, close };
  // In the capture phase, so it comes before the page's own key handlers.
  if (open.length === 0) window.addEventListener("keydown", onKey, true);
  open.push(entry);

  node.tabIndex = -1;
  const wanted = node.querySelector<HTMLElement>("[data-autofocus]");
  focus(wanted && !(typing(wanted) && window.matchMedia("(pointer: coarse)").matches) ? wanted : node);

  return () => {
    open.splice(open.indexOf(entry), 1);
    if (open.length === 0) window.removeEventListener("keydown", onKey, true);
    handOver = opener;
    // After the page has settled: another dialog may have opened in this one's place.
    queueMicrotask(() => {
      handOver = null;
      const top = open.at(-1);
      if (!opener?.isConnected || (top && !top.node.contains(opener))) return;
      // A button in the phone's side menu slides off screen with it: go to the button that opens the menu.
      const drawer = opener.closest(".sidenav:not(.open)");
      const gone = opener.getClientRects().length === 0 || (drawer !== null && getComputedStyle(drawer).transform !== "none");
      const back = gone ? document.querySelector<HTMLElement>(".topbar button") : opener;
      if (back) focus(back);
    });
  };
}

/** `onClose` may be a new function on every render; the ref stays the same, so a redraw never moves focus. */
export function useDialog(onClose: () => void): (node: HTMLElement | null) => void {
  const close = useRef(onClose);
  close.current = onClose;
  const leave = useRef<(() => void) | null>(null);
  return useCallback((node: HTMLElement | null) => {
    leave.current?.();
    leave.current = node ? enter(node, () => close.current()) : null;
  }, []);
}
