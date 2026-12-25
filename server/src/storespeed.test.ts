import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Store } from "./store.js";

const add = (store: Store, id: number, title: string, adult = false) => store.addToLibrary({ mangaId: id, sourceId: "s", sourceName: "A", title, adult });

describe("writes that belong together", () => {
  it("land together, or not at all, also when one runs inside another", () => {
    const store = new Store(":memory:");
    expect(() =>
      store.transaction(() => {
        store.setSetting("a", "1");
        store.setChaptersRead(1, [1, 2, 3], true); // a transaction of its own
        throw new Error("stop");
      }),
    ).toThrow("stop");
    expect(store.getSetting("a")).toBeNull();
    expect(store.readChapterIds(1)).toEqual([]);
    store.setChaptersRead(1, [1, 2], true);
    expect(store.readChapterIds(1)).toEqual([1, 2]);
  });

  it("are in the file for another connection as soon as the call returns", () => {
    const dir = mkdtempSync(join(tmpdir(), "sapphire-store-"));
    const file = join(dir, "s.db");
    const store = new Store(file);
    store.setChaptersRead(5, [51, 52], true);
    const other = new DatabaseSync(file);
    expect(other.prepare("SELECT COUNT(*) AS n FROM chapters_read").get()).toMatchObject({ n: 2 });
    expect(other.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "wal" });
    other.close();
    store.close();
    rmSync(dir, { recursive: true });
  });
});

describe("one library series", () => {
  it("reads the same as in the whole list, shelves, place and unread count included", () => {
    const store = new Store(":memory:");
    add(store, 1, "Half Read");
    add(store, 2, "Never Opened", true);
    add(store, 3, "Read Elsewhere");
    for (const id of [1, 2, 3]) store.setChapterNumbers(id, [1, 2, 3, 4]);
    store.saveProgress(1, { chapterId: 12, chapterNumber: 2, chapterName: "2", pageIndex: 3, pageOffset: 0.5, finished: true });
    store.recordReadNumbers(3, [1, 2, 3], true);
    store.setSeriesCategories(1, [store.createCategory("Reading"), store.createCategory("Favorites")]);
    for (const item of store.library(true)) expect(store.libraryItem(item.mangaId)).toEqual(item);
    expect(store.library(true).map((i) => [i.mangaId, i.unread]).sort()).toEqual([[1, 2], [2, 4], [3, 1]]);
    expect(store.library().map((i) => i.mangaId).sort()).toEqual([1, 3]);
    expect(store.libraryItem(1)?.categories).toHaveLength(2);
    expect(store.libraryItem(99)).toBeNull();
  });
});
