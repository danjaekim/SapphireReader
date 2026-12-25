import { describe, expect, it } from "vitest";
import { removeStaleCaches } from "./cachecleanup.js";
import { Store } from "./store.js";

describe("old cached answers", () => {
  it("removes only expired MangaBaka and MangaUpdates lists", () => {
    const store = new Store(":memory:");
    const now = Date.now();
    const value = (days: number) => JSON.stringify({ at: now - days * 24 * 3600_000, list: [] });
    const gone = ["mb_tag.5", "mb_tag.5.erotica", "mb_tagpage.5.any.1", "mu_recs.77"];
    const fresh = ["mb_tag.6", "mb_tagpage.6.any.1", "mu_recs.78"];
    // Old, but not these caches: similar names and the owner's own settings.
    const others = ["mb_tags.5", "mb_tag", "mb_tag_5", "mbXtag.5", "mu_recsX.7", "mb_links_v", "primary_tags.some title", "favorite_tags", "hidden_tags", "automation", "xmb_tag.5"];
    for (const key of [...gone, ...others]) store.setSetting(key, value(30));
    for (const key of fresh) store.setSetting(key, value(6));
    expect(removeStaleCaches(store, now)).toBe(gone.length);
    expect(gone.filter((k) => store.getSetting(k) !== null)).toEqual([]);
    expect([...fresh, ...others].filter((k) => store.getSetting(k) === null)).toEqual([]);
  });
});
