/** How the reader looks and moves on this device (kept in the browser, not on the NAS). */
export interface ReaderSettings {
  /** Widest a scrolling chapter gets, in pixels. */
  width: number;
  /** How much darker than the screen's own brightness, 0 (off) to 80 percent. */
  dim: number;
  /** Auto-scroll speed, 1 to 10. */
  speed: number;
  /** Scroll straight on into the next chapter. */
  continuous: boolean;
}
export const DEFAULTS: ReaderSettings = { width: 800, dim: 0, speed: 4, continuous: false };
export const WIDTHS = { min: 400, max: 1600, step: 50 };
export const DIMS = { min: 0, max: 80, step: 5 };
export const SPEEDS = { min: 1, max: 10, step: 1 };
const KEY = "sapphire.reader";

const within = (v: unknown, range: { min: number; max: number }, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(range.max, Math.max(range.min, v)) : fallback;

/** Reads saved settings; anything missing or odd falls back to its default. */
export function parseSettings(raw: string | null): ReaderSettings {
  let v: Partial<Record<keyof ReaderSettings, unknown>> = {};
  try {
    v = (JSON.parse(raw ?? "{}") as typeof v | null) ?? {};
  } catch {
    // Defaults.
  }
  return {
    width: within(v.width, WIDTHS, DEFAULTS.width),
    dim: within(v.dim, DIMS, DEFAULTS.dim),
    speed: within(v.speed, SPEEDS, DEFAULTS.speed),
    continuous: v.continuous === true,
  };
}

export function loadSettings(): ReaderSettings {
  try {
    return parseSettings(localStorage.getItem(KEY));
  } catch {
    return DEFAULTS;
  }
}
export function saveSettings(s: ReaderSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Kept for this visit only.
  }
}

/** Pixels a second. Each step is about a third faster, from a slow read to a skim. */
export const scrollRate = (speed: number) => Math.round(40 * 1.33 ** (speed - 1));
