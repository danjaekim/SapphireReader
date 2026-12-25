import { describe, expect, it } from "vitest";
import { inParallel } from "../../web/src/parallel.js";

const tick = () => new Promise((r) => setTimeout(r, 1));

describe("inParallel (saving pages to the phone)", () => {
  it("does everything once, never more than the limit at a time", async () => {
    let running = 0;
    let most = 0;
    const done: number[] = [];
    await inParallel([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      most = Math.max(most, ++running);
      await tick();
      running--;
      done.push(n);
    });
    expect(most).toBe(3);
    expect([...done].sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("stops starting work after a failure and throws once the rest has settled", async () => {
    const started: number[] = [];
    let running = 0;
    const run = inParallel([0, 1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      started.push(n);
      running++;
      await tick();
      if (n !== 1) await tick();
      running--;
      if (n === 1) throw new Error("page 2");
    });
    await expect(run).rejects.toThrow("page 2");
    expect(running).toBe(0);
    expect(started.length).toBeLessThan(6);
  });

  it("is fine with nothing to do", async () => {
    await inParallel([], 3, async () => {
      throw new Error("never");
    });
  });
});
