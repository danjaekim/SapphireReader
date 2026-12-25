import { describe, expect, it, vi } from "vitest";
// The web app's React isn't installed for the server tests, and the sums need none of it.
vi.mock("react", () => ({}));
const { blocksFor, CHUNK } = await import("../../web/src/windowing.js");

const none = new Map<number, number>();

describe("blocksFor (long chapter lists)", () => {
  it("covers every row once, in order", () => {
    const blocks = blocksFor(1203, none, 50, 20_000, 21_000);
    expect(blocks[0].start).toBe(0);
    expect(blocks.at(-1)!.end).toBe(1203);
    blocks.slice(1).forEach((b, i) => expect(b.start).toBe(blocks[i].end));
  });

  it("draws only what's near, and gaps keep the full height", () => {
    const blocks = blocksFor(1200, none, 50, 20_000, 21_000);
    const drawn = blocks.filter((b) => b.gap === undefined);
    expect(drawn).toEqual([{ start: 400, end: 440 }]);
    const gaps = blocks.reduce((n, b) => n + (b.gap ?? 0), 0);
    expect(gaps + CHUNK * 50).toBe(60_000);
  });

  it("uses measured heights where it has them", () => {
    const blocks = blocksFor(120, new Map([[0, 5000]]), 50, 4000, 4500);
    expect(blocks).toEqual([{ start: 0, end: 40 }, { start: 40, end: 120, gap: 4000 }]);
  });

  it("keeps the row with keyboard focus drawn", () => {
    const drawn = blocksFor(1200, none, 50, 0, 100, 1199).filter((b) => b.gap === undefined);
    expect(drawn).toEqual([{ start: 0, end: 40 }, { start: 1160, end: 1200 }]);
  });
});
