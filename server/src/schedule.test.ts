import { afterEach, describe, expect, it, vi } from "vitest";
import { scheduleChecks } from "./schedule.js";

afterEach(() => void vi.useRealTimers());

describe("scheduled library check", () => {
  it("runs soon after start and then every interval", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    scheduleChecks(6, run);
    vi.advanceTimersByTime(2 * 60_000);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(6 * 3_600_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
  it("is off at 0 hours", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    scheduleChecks(0, run);
    vi.advanceTimersByTime(48 * 3_600_000);
    expect(run).not.toHaveBeenCalled();
  });
});
