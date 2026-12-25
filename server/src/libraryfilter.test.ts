import { describe, expect, it } from "vitest";
import { choicesOf, filterParams, filtersFrom, knownFilters, matchesFilters, sortLibrary, type FilterableItem, type LibraryFilters } from "../../web/src/libraryFilter.js";
import { Store } from "./store.js";

const item = (mangaId: number, over: Partial<FilterableItem> = {}): FilterableItem => ({
  mangaId, title: `T${mangaId}`, sourceId: "1", sourceName: "Asura", genres: [], progress: {}, readThrough: 3, unread: 2, updatedAt: null, ...over,
});
const none: LibraryFilters = { sources: [], tags: [], state: null };
const ids = (items: FilterableItem[], f: Partial<LibraryFilters>) => items.filter((i) => matchesFilters(i, { ...none, ...f })).map((i) => i.mangaId);

describe("library filters", () => {
  const items = [
    item(1, { genres: ["Sci-Fi", "Action"] }),
    item(2, { genres: ["Science Fiction"], sourceId: "2", sourceName: "MangaFire", unread: 0 }),
    item(3, { genres: ["Action"], sourceId: "2", sourceName: "MangaFire", progress: null, readThrough: null, unread: 9 }),
    item(4, { progress: null, readThrough: null, unread: null }),
  ];

  it("matches any picked source and every picked tag, however the tag is spelled", () => {
    const { tags, sources } = choicesOf(items);
    expect(sources).toEqual([{ id: "1", label: "Asura", count: 2 }, { id: "2", label: "MangaFire", count: 2 }]);
    const id = (label: string) => tags.find((t) => t.label === label)!.id;
    expect(tags.map((t) => [t.label, t.count])).toEqual([["Action", 2], ["Sci-Fi", 2]]);
    expect(ids(items, { sources: ["1", "2"] })).toEqual([1, 2, 3, 4]);
    expect(ids(items, { tags: [id("Sci-Fi")] })).toEqual([1, 2]);
    expect(ids(items, { tags: [id("Sci-Fi"), id("Action")] })).toEqual([1]);
    expect(ids(items, { tags: [id("Action")], sources: ["2"] })).toEqual([3]);
  });

  it("tells unread, not started and caught up apart", () => {
    expect(ids(items, { state: "unread" })).toEqual([1, 3]);
    expect(ids(items, { state: "new" })).toEqual([3, 4]);
    expect(ids(items, { state: "done" })).toEqual([2]);
    // Read on another source: started, though there's no place saved here.
    expect(ids([item(5, { progress: null, readThrough: 4 })], { state: "new" })).toEqual([]);
  });

  it("survives a trip through the address, and ignores what the library doesn't have", () => {
    const f: LibraryFilters = { sources: ["2"], tags: ["action"], state: "done" };
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filterParams(f))) for (const x of [v].flat()) if (x) qs.append(k, x);
    expect(filtersFrom(qs)).toEqual(f);
    expect(filtersFrom(new URLSearchParams("show=nonsense")).state).toBeNull();
    expect(knownFilters({ ...f, sources: ["2", "18plus"], tags: ["secret tag"] }, choicesOf(items))).toEqual({ sources: ["2"], tags: [], state: "done" });
  });

  it("sorts by the newest chapter found, keeping the given order for the rest", () => {
    const list = [item(1), item(2, { updatedAt: "2026-01-01" }), item(3), item(4, { updatedAt: "2026-02-01" })];
    expect(sortLibrary(list, "updated").map((i) => i.mangaId)).toEqual([4, 2, 1, 3]);
    expect(list[0].mangaId).toBe(1);
  });
});

describe("store.library", () => {
  it("carries genres and when a new chapter was last found, only for series you may see", () => {
    const store = new Store(":memory:");
    store.addToLibrary({ mangaId: 1, sourceId: "1", sourceName: "Asura", title: "Nano Machine" });
    store.addToLibrary({ mangaId: 2, sourceId: "3", sourceName: "ToonGod", title: "Hidden One", adult: true });
    store.setGenres(1, ["Action"]);
    store.setGenres(2, ["Smut"]);
    expect(store.library()[0]).toMatchObject({ genres: ["Action"], updatedAt: null });
    store.addUpdate({ mangaId: 1, title: "Nano Machine", sourceName: "Asura", adult: false, latestNumber: 5, newCount: 1, caughtUp: true });
    expect(store.library()[0].updatedAt).toMatch(/^\d{4}-/);
    expect(choicesOf(store.library())).toEqual({ sources: [{ id: "1", label: "Asura", count: 1 }], tags: [{ id: "action", label: "Action", count: 1 }] });
  });
});
