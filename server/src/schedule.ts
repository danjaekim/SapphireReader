/**
 * The library check on a timer. It runs with or without ntfy: the Updates page, downloading ahead and move
 * offers all come from it, and only the push alerts need somewhere to go.
 */
export function scheduleChecks(everyHours: number, run: () => void): void {
  if (!(everyHours > 0)) return;
  // First a couple of minutes after start, so the engine has time to boot.
  setTimeout(run, 2 * 60_000);
  setInterval(run, everyHours * 3_600_000);
}
