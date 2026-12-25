/** Room for offline chapters on this phone or tablet, as the browser estimates it. Sizes only, never titles. */
import { useEffect, useState } from "react";

export function size(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

export interface Space {
  used: number;
  free: number;
  /** Little enough left that saving more may fail, or the browser may start clearing things. */
  low: boolean;
}

/** Null when the browser didn't say (both numbers are optional in its answer). */
export function spaceFrom({ usage, quota }: { usage?: number; quota?: number }): Space | null {
  if (usage === undefined || !quota) return null;
  const free = Math.max(0, quota - usage);
  return { used: usage, free, low: free < 200e6 || free < quota * 0.1 };
}

/** Asked again whenever `changed` does (a chapter saved or removed). */
export function useSpace(changed: unknown): Space | null {
  const [space, setSpace] = useState<Space | null>(null);
  useEffect(() => {
    let gone = false;
    navigator.storage?.estimate?.().then((e) => !gone && setSpace(spaceFrom(e)), () => {});
    return () => {
      gone = true;
    };
  }, [changed]);
  return space;
}
