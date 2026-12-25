import { describe, expect, it } from "vitest";
import { DEFAULTS, parseSettings, scrollRate } from "../../web/src/readerSettings.js";

describe("reader settings on this device", () => {
  it("falls back to defaults for nothing, nonsense and missing parts", () => {
    expect(parseSettings(null)).toEqual(DEFAULTS);
    expect(parseSettings("not json")).toEqual(DEFAULTS);
    expect(parseSettings("null")).toEqual(DEFAULTS);
    expect(parseSettings('{"dim":30,"width":"wide"}')).toEqual({ ...DEFAULTS, dim: 30 });
  });

  it("scrolls on into the next chapter only when switched on", () => {
    expect(DEFAULTS.continuous).toBe(false);
    expect(parseSettings('{"continuous":"yes"}').continuous).toBe(false);
    expect(parseSettings('{"continuous":true}').continuous).toBe(true);
  });

  it("keeps values in range, so the page can't go black or vanish", () => {
    expect(parseSettings('{"dim":100,"width":5,"speed":99}')).toMatchObject({ dim: 80, width: 400, speed: 10 });
  });

  it("gets faster with every step", () => {
    const rates = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(scrollRate);
    expect(rates).toEqual([...rates].sort((a, b) => a - b));
    expect(new Set(rates).size).toBe(10);
  });
});
