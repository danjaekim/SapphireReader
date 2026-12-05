import { describe, expect, it } from "vitest";
import { oneCopyEach } from "./copies.js";

const ch = (id: number, n: number, scanlator: string | null) => ({ id, chapterNumber: n, scanlator });

describe("oneCopyEach", () => {
  const list = [ch(1, 1, "official"), ch(2, 1, null), ch(3, 2, null), ch(4, 3, "official"), ch(5, 3, null), ch(6, -1, null)];
  it("keeps the official copy of a chapter listed twice by default", () => {
    expect(oneCopyEach(list, null).map((c) => c.id)).toEqual([1, 3, 4, 6]);
  });
  it("keeps the picked group's copy, falling back to the one there is", () => {
    expect(oneCopyEach(list, "").map((c) => c.id)).toEqual([2, 3, 5, 6]);
  });
  it("keeps every copy when asked", () => {
    expect(oneCopyEach(list, "all")).toHaveLength(6);
  });
});
