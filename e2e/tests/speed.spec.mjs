import { expect, test } from "../app.mjs";

for (const [name, button] of [
  ["library", "Check for new chapters"],
  ["updates", "Check now"],
]) {
  test(`Checking from ${name} counts up and then finishes`, async ({ page, engine }) => {
    engine.delay = (kind) => (kind === "query" ? 250 : 0);
    try {
      await page.goto(`/#/${name}`);
      await page.getByRole("button", { name: button }).click();
      await expect(page.getByRole("button", { name: /^Checking [1-9]\d* of 24…$/ })).toBeVisible();
      await expect(page.getByRole("button", { name: button })).toBeEnabled({ timeout: 20_000 });
    } finally {
      engine.delay = () => 0;
    }
  });
}
