import { describe, expect, it, vi } from "vitest";
// The web app's React isn't installed for the server tests, and the sums need none of it.
vi.mock("react", () => ({}));
const { spaceFrom, size } = await import("../../web/src/storageSpace.js");

describe("room for offline chapters", () => {
  it("says what's used and left", () => {
    expect(spaceFrom({ usage: 1.2e9, quota: 31.2e9 })).toEqual({ used: 1.2e9, free: 30e9, low: false });
    expect([size(1.2e9), size(30e9), size(0)]).toEqual(["1.2 GB", "30.0 GB", "1 MB"]);
  });
  it("warns under 200 MB or a tenth", () => {
    expect(spaceFrom({ usage: 850e6, quota: 1e9 })!.low).toBe(true); // 150 MB left
    expect(spaceFrom({ usage: 92e9, quota: 100e9 })!.low).toBe(true); // 8%
    expect(spaceFrom({ usage: 700e6, quota: 1e9 })!.low).toBe(false);
  });
  it("stays quiet when the browser doesn't say", () => {
    expect(spaceFrom({})).toBeNull();
    expect(spaceFrom({ usage: 1, quota: 0 })).toBeNull();
  });
});
