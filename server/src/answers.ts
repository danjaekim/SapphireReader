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
  private readonly entries = new RecentMap<string, { until: number; value: Promise<Listing>; early: Promise<Listing> }>(60);

  /**
   * `ask` may hand what's there so far to `early` while slow sites are still out; whoever asked with
   * `full: false` then gets that, and the whole answer by asking again with `full: true`.
   */
  get<T extends Listing>(key: unknown[], ask: (early: (partial: T | Promise<T>) => void) => Promise<T>, full = true): Promise<T> {
    const k = JSON.stringify(key);
    const answer = (e: { value: Promise<Listing>; early: Promise<Listing> }) => (full ? e.value : Promise.race([e.value, e.early])) as Promise<T>;
    const have = this.entries.get(k);
    if (have && Date.now() < have.until) return answer(have);
    let tell: (partial: T | Promise<T>) => void = () => undefined;
    const early = new Promise<T>((resolve) => (tell = resolve));
    early.catch(() => undefined);
    const value = ask(tell);
    const entry = { until: Infinity, value, early };
    this.entries.set(k, entry);
    value.then(
      (r) => {
        entry.until = r.groups.length === 0 ? 0 : Date.now() + (r.failed.length > 0 ? PARTIAL_MS : FRESH_MS);
      },
      () => {
        entry.until = 0;
      },
    );
    return answer(entry);
  }

  /** Something that shapes these answers changed; requests still running won't be remembered either. */
  clear(): void {
    this.entries.clear();
  }
}
