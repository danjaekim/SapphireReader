/**
 * Runs `work` over every item, at most `limit` at a time, starting them in order. The first failure stops
 * new work, waits for what's already running, then throws, so nothing carries on in the background.
 */
export async function inParallel<T>(items: T[], limit: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let at = 0;
  const errors: unknown[] = [];
  const lane = async () => {
    while (at < items.length && errors.length === 0) {
      const i = at++;
      try {
        await work(items[i], i);
      } catch (err) {
        errors.push(err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  if (errors.length > 0) throw errors[0];
}
