import { useEffect, useState } from "react";
import { updatesCount } from "./api";
import { isOffline } from "./connection";

/**
 * How many rows the Updates page has, for the number on its menu entry and tab. One value for both;
 * anything that changes the list says so here.
 */
let ask = () => {};
let show = (_n: number) => {};

/** Something changed the list (a check finished, say): ask again. */
export const refreshUpdatesCount = () => ask();
/** The Updates page has just loaded the rows themselves, so the number needs no second request. */
export const setUpdatesCount = (n: number) => show(n);

/** `scope` changes when 18+ mode does: the old number may include series that are now out of reach. */
export function useUpdatesCount(scope: boolean, offline: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    setCount(0);
    // A slow answer must not overwrite a newer one.
    let latest = 0;
    ask = () => {
      if (isOffline()) return;
      const mine = ++latest;
      // Quiet when it fails: the number is a hint, and the offline bar already says what's wrong.
      updatesCount().then((n) => mine === latest && setCount(n), () => {});
    };
    show = (n) => {
      latest++;
      setCount(n);
    };
    const back = () => document.visibilityState === "visible" && ask();
    const onMove = () => ask();
    window.addEventListener("hashchange", onMove);
    document.addEventListener("visibilitychange", back);
    ask();
    return () => {
      latest++;
      window.removeEventListener("hashchange", onMove);
      document.removeEventListener("visibilitychange", back);
    };
  }, [scope, offline]);
  return offline ? 0 : count;
}

/** The little number; its spoken form says what it counts. */
export function CountBadge({ count, className }: { count: number; className: string }) {
  if (count <= 0) return null;
  return (
    <>
      <span className={className} aria-hidden="true">{count > 99 ? "99+" : count}</span>
      <span className="srOnly">{count} series with new chapters</span>
    </>
  );
}
