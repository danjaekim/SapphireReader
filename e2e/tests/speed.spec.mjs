import { expect, test } from "../app.mjs";

test.use({ library: "speed" });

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

test("Library covers are small copies, and the series page has the full one", async ({ page, request }) => {
  await page.goto("/#/library");
  const cover = page.locator(".gridCard:not(.skelItem) .gridCover img").first();
  await expect.poll(() => cover.evaluate((i) => i.naturalWidth)).toBe(480);
  const src = await cover.getAttribute("src");
  expect((await request.get(src)).headers()["content-type"]).toBe("image/webp");
  await page.goto("/#/series/1001");
  await expect.poll(() => page.locator(".seriesCover").evaluate((i) => i.naturalWidth)).toBe(600);
});
