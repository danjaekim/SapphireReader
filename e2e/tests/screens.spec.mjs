import { chapterId, PAGES, titleOf } from "../engine.mjs";
import { expect, test } from "../app.mjs";

test.use({ library: "screens" });

test("Home shows where you left off", async ({ page }) => {
  await page.goto("/#/home");
  await expect(page.getByRole("heading", { name: "Continue reading" })).toBeVisible();
  await expect(page.getByText(titleOf(1000)).first()).toBeVisible();
});

test("Library lists every series and filters by title", async ({ page }) => {
  await page.goto("/#/library");
  await expect(page.locator(".gridCard:not(.skelItem)")).toHaveCount(24);
  await page.getByPlaceholder("Filter library").fill(titleOf(1013));
  await expect(page.locator(".gridCard:not(.skelItem)")).toHaveCount(1);
});

test("Search finds a series and opens it", async ({ page }) => {
  await page.goto(`/#/search?q=${encodeURIComponent(titleOf(2001))}`);
  await page.locator(".gridCard:not(.skelItem) a", { hasText: titleOf(2001) }).first().click();
  await expect(page).toHaveURL(/#\/series\/2001$/);
  await expect(page.getByRole("heading", { name: titleOf(2001) })).toBeVisible();
});

test("Discover shows series and loads more on scroll", async ({ page }) => {
  await page.goto("/#/discover?mode=popular");
  const cards = page.locator(".gridCard:not(.skelItem)");
  await expect(cards.first()).toBeVisible();
  // One page from the four sources is 48 series.
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    expect(await cards.count()).toBeGreaterThan(48);
  }).toPass();
});

test("Series page lists its chapters", async ({ page }) => {
  await page.goto("/#/series/1001");
  await expect(page.getByRole("heading", { name: titleOf(1001) })).toBeVisible();
  await expect(page.locator(`a[href="#/read/1001/${chapterId(1001, 30)}"]`).first()).toBeAttached();
});

test("Reading a chapter to the end marks it read", async ({ page, request }) => {
  const id = chapterId(1012, 1);
  await page.goto(`/#/read/1012/${id}`);
  await expect(page.locator(".strip img")).toHaveCount(PAGES);
  await expect(page.locator(".strip img").first()).not.toHaveClass(/pending/);
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const saved = await (await request.get("/api/manga/1012/saved")).json();
    expect(saved.readChapterIds).toContain(id);
  }).toPass();
});

for (const [name, heading] of [
  ["updates", "Updates"],
  ["history", "History"],
  ["liked", "Liked"],
  ["downloads", "Downloads"],
  ["sources", "Sources"],
  ["merges", "Suggested merges"],
  ["status", "Software update"],
]) {
  test(`${heading} opens`, async ({ page }) => {
    await page.goto(`/#/${name}`);
    await expect(page.locator("main")).toContainText(/\w+/);
    await expect(page.getByText(heading, { exact: true }).locator("visible=true").first()).toBeVisible();
  });
}

test("18+ pages stay hidden until unlocked", async ({ page }) => {
  await page.goto("/#/home");
  await expect(page.getByRole("heading", { name: "Continue reading" })).toBeVisible();
  await expect(page.getByText("Discover (18+)")).toHaveCount(0);
});
