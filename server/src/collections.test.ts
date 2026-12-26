import { describe, expect, it } from "vitest";
import { creatorKeys, nextSlot, placeOf, relatedTo, slotsOf, type Item } from "./collections.js";
import { normalizeTitle } from "./search.js";

const me = creatorKeys(["Shiokaze", "Minato Ren"]);
const labels = (titles: string[], creators = me) => {
  const list = titles.map((title, i) => ({ mangaId: i + 1, title }));
  const r = relatedTo(list[0], list, creators);
  return { name: r.name, found: Object.fromEntries(r.found.map((f) => [f.entry.title, f.label])) };
};

describe("relatedTo", () => {
  it("links parts however they're numbered, across Japanese and English names", () => {
    const { name, found } = labels([
      "[Shiokaze (Minato Ren)] Natsu no Umi 2 | Summer Sea 2 [English] [Digital]",
      "[Shiokaze (Minato Ren)] Natsu no Umi | Summer Sea [English] {Group}",
      "[Minato Ren] Natsu no Umi 3 [English] [Decensored]",
      "[Shiokaze (Minato Ren)] Summer Sea Ch. 4 [English]",
      "[Shiokaze (Minato Ren)] The Summer Sea Part 5 [English]",
      "Summer Sea 6 (Minato Ren) [English]",
      "[Shiokaze] Natsu no Umi (7) [English]",
      "[Shiokaze (Minato Ren)] Natsu no Umi 1-3 | Summer Sea 1-3 [English]",
      "[Shiokaze (Minato Ren)] Natsu no Umi Soushuuhen | Summer Sea Compilation [English]",
      "[Shiokaze (Minato Ren)] Natsu no Umi After [English]",
      "[Shiokaze (Minato Ren)] Natsu no Umi 2 After [English]",
      "[Shiokaze (Minato Ren)] Natsu no Umi -Yoru no Bu- [English]",
      "[Shiokaze (Minato Ren)] Natsu no Umi 8 ~Owari~ [English]",
    ]);
    expect(name).toBe("Summer Sea");
    expect(Object.values(found)).toEqual(expect.arrayContaining(["1", "2", "3", "4", "5", "6", "7", "8", "1–3", "Compilation", "After", "2 After", "Side story"]));
    expect(Object.keys(found)).toHaveLength(13);
  });
  it("reads word parts", () => {
    expect(labels(["[Shiokaze] Fuyu no Yama Zenpen [English]", "[Shiokaze] Fuyu no Yama Kouhen [English]"]).found).toEqual({
      "[Shiokaze] Fuyu no Yama Zenpen [English]": "1",
      "[Shiokaze] Fuyu no Yama Kouhen [English]": "2",
    });
    expect(Object.values(labels(["[Shiokaze] Aki no Sora II [English]", "[Shiokaze] Aki no Sora [English]"]).found)).toEqual(["2", "1"]);
    expect(Object.values(labels(["[Shiokaze] 夏の海2 [English]", "[Shiokaze] 夏の海 [English]"]).found)).toEqual(["2", "1"]);
  });
  it("leaves out other works and same-named ones by someone else", () => {
    const { found } = labels(["[Shiokaze (Minato Ren)] Summer Sea [English]", "[Shiokaze (Minato Ren)] Winter Hill 2 [English]", "[Other (Someone)] Summer Sea 2 [English]", "Summer Sea 2 (Someone Else) [English]", "[Shiokaze (Minato Ren)] Artbook 2024 [English]"]);
    expect(Object.keys(found)).toHaveLength(1);
  });
  it("doesn't take years or room numbers for parts, nor two subtitles for a series", () => {
    expect(Object.keys(labels(["[Shiokaze] Room 203", "[Shiokaze] Room 205"]).found)).toHaveLength(1);
    expect(Object.keys(labels(["[Shiokaze] Letters: Ana", "[Shiokaze] Letters: Bea"]).found)).toHaveLength(1);
  });
});

describe("slotsOf", () => {
  const item = (mangaId: number, title: string, label: string, pos: number | null = null): Item => ({ mangaId, title, label, pos, sourceId: "3", sourceName: "S" });
  const show = (items: Item[]) => slotsOf(items, normalizeTitle).map((s) => [s.label, ...s.items.map((i) => i.mangaId)]);
  it("orders parts, extras, then compilations, with copies sharing a spot", () => {
    expect(show([item(1, "X Compilation", "Compilation"), item(2, "X After", "After"), item(3, "X 10", "10"), item(4, "X 2", "2"), item(5, "X", "1"), item(6, "X 2 [HD]", "2"), item(7, "X 1-3", "1–3")])).toEqual([
      ["1", 5], ["2", 4, 6], ["10", 3], ["After", 2], ["1–3", 7], ["Compilation", 1],
    ]);
  });
  it("keeps your order and slots new finds in by their part", () => {
    expect(show([item(1, "X", "1", 1), item(2, "X 2", "2", 0), item(3, "X 3", "3"), item(4, "X 2 copy", "2")])).toEqual([["2", 2, 4], ["1", 1], ["3", 3]]);
  });
  it("goes on from a compilation to the first part it doesn't cover, never to a compilation", () => {
    const slots = slotsOf([item(1, "X", "1"), item(2, "X 2", "2"), item(3, "X 3", "3"), item(4, "X After", "After"), item(5, "X 1-2", "1–2")], normalizeTitle);
    const at = (l: string) => slots.find((s) => s.label === l)!;
    expect(nextSlot(slots, at("1–2"))?.label).toBe("3");
    expect(nextSlot(slots, at("3"))?.label).toBe("After");
    expect(nextSlot(slots, at("After"))).toBeNull();
  });
  it("reads typed labels", () => {
    expect(placeOf("1-3")).toMatchObject({ kind: "comp", from: 1, to: 3 });
    expect(placeOf("2.5")).toMatchObject({ kind: "part", sort: 2.5 });
    expect(placeOf("2 After").sort).toBe(2.5);
  });
});
