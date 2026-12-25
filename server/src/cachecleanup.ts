/**
 * MangaBaka and MangaUpdates answers kept in the settings table are asked for again after a week (routes/mangabaka.ts),
 * but the old rows stayed for good. This removes the expired ones, and only those three kinds.
 */
import type { Store } from "./store.js";

/** How long routes/mangabaka.ts treats each as fresh. */
export const CACHE_FRESH_MS = 7 * 24 * 3600_000;
export const CACHE_PREFIXES = ["mb_tag.", "mb_tagpage.", "mu_recs."];

export function removeStaleCaches(store: Store, now = Date.now()): number {
  return store.transaction(() => {
    let removed = 0;
    for (const prefix of CACHE_PREFIXES) {
      for (const { key, value } of store.settingsLike(prefix)) {
        let at: unknown;
        try {
          at = (JSON.parse(value) as { at?: unknown } | null)?.at;
        } catch {
          // Unreadable: it would ask again anyway.
        }
        if (typeof at === "number" && now - at < CACHE_FRESH_MS) continue;
        store.deleteSetting(key);
        removed++;
      }
    }
    return removed;
  });
}
