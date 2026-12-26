import { expect, test } from "../app.mjs";

test.use({ library: "slow" });

test("A slow source doesn't hold up Discover, and its series join below what's on screen", async ({ page, engine }, info) => {
  // Source 4 takes its time over every list.
  engine.delay = (kind, v) => (kind === "query" && v.input?.source === "4" ? 4000 : 0);
  try {
    await page.goto("/#/discover?mode=latest");
    const titles = page.locator(".gridCard:not(.skelItem) .gridTitle");
    await expect(page.getByText("1 still to answer…")).toBeVisible({ timeout: 3500 });
    const inView = () => titles.evaluateAll((all) => all.filter((t) => t.closest(".gridCard").getBoundingClientRect().top < innerHeight).map((t) => t.textContent));
    const before = await inView();
    expect(before.length).toBeGreaterThan(1);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/slow-${info.project.name}.png` });
    await expect(page.getByText("still to answer")).toHaveCount(0, { timeout: 15_000 });
    expect(await inView()).toEqual(before);
    // The covers you can see are there.
    await expect.poll(() => page.locator(".gridCard:not(.skelItem) img.loaded").count()).toBeGreaterThanOrEqual(before.length);
    await page.mouse.wheel(0, 200_000);
    await expect(titles.filter({ hasText: /./ })).not.toHaveCount(0);
    const from4 = () => page.locator(".gridCard[data-key]").filter({ hasText: "Mangafreak" }).count();
    expect(await from4()).toBeGreaterThan(0);
  } finally {
    engine.delay = () => 0;
  }
});
