import { RecentMap } from "./recent.js";

const FRESH_MS = 5 * 60 * 1000;
/** Some sites didn't answer: worth another try soon. */
const PARTIAL_MS = 60 * 1000;

interface Listing {
  groups: unknown[];
  failed: unknown[];
}

/**
 * Remembers what the sites answered to a search or a Discover list for a few minutes, so asking the same again
 * (a reload, another device, going back after a while) doesn't go out to every site. Identical requests made at
 * the same moment share one. Nothing found and errors aren't remembered.
 */
export class AnswerCache {
  private readonly entries = new RecentMap<string, { until: number; value: Promise<Listing> }>(60);

  get<T extends Listing>(key: unknown[], ask: () => Promise<T>): Promise<T> {
    const k = JSON.stringify(key);
    const have = this.entries.get(k);
    if (have && Date.now() < have.until) return have.value as Promise<T>;
    const value = ask();
    const entry = { until: Infinity, value };
    this.entries.set(k, entry);
    value.then(
      (r) => {
        entry.until = r.groups.length === 0 ? 0 : Date.now() + (r.failed.length > 0 ? PARTIAL_MS : FRESH_MS);
      },
      () => {
        entry.until = 0;
      },
    );
    return value;
  }

  /** Something that shapes these answers changed; requests still running won't be remembered either. */
  clear(): void {
    this.entries.clear();
  }
}
