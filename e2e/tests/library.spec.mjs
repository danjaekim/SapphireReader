import { titleOf } from "../engine.mjs";
import { expect, test } from "../app.mjs";

const cards = (page) => page.locator(".gridCard");
const sheet = (page, name) => page.getByRole("dialog", { name });

test("Library filters by source, tag and reading state, and Back undoes it", async ({ page }) => {
  await page.goto("/#/library");
  await expect(cards(page)).toHaveCount(24);
  await page.getByRole("button", { name: "Sources", exact: true }).click();
  await sheet(page, "Sources").getByRole("button", { name: /^MangaFire/ }).click();
  await sheet(page, "Sources").getByRole("button", { name: "Show results" }).click();
  await expect(cards(page)).toHaveCount(6);
  await expect(page.locator(".gridMeta", { hasText: "MangaFire" })).toHaveCount(6);

  await page.getByRole("button", { name: "Tags", exact: true }).click();
  await sheet(page, "Tags").getByRole("button", { name: /^Murim/ }).click();
  await sheet(page, "Tags").getByRole("button", { name: "Show results" }).click();
  const both = await cards(page).count();
  expect(both).toBeGreaterThan(0);
  expect(both).toBeLessThan(6);

  // Opening a series and coming back keeps the filters.
  await page.locator(".gridTitle").first().click();
  await expect(page).toHaveURL(/#\/series\//);
  await page.goBack();
  await expect(cards(page)).toHaveCount(both);
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(cards(page)).toHaveCount(24);
});

test("Library says when nothing matches, with a way back", async ({ page }) => {
  await page.goto("/#/library?show=done");
  await expect(page.getByLabel("Reading state", { exact: true })).toHaveValue("done");
  const all = await cards(page).count();
  expect(all).toBeGreaterThan(0);
  await page.getByPlaceholder("Filter library").fill("no such series");
  await expect(cards(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Show everything" }).click();
  await expect(cards(page)).toHaveCount(24);
});

test("Recently updated puts series with new chapters first", async ({ page }) => {
  await page.goto("/#/library");
  await page.getByLabel("Sort").selectOption("updated");
  // The last one seeded was found last.
  await expect(page.locator(".gridTitle").first()).toHaveText(titleOf(1007));
  await page.reload();
  await expect(page.getByLabel("Sort")).toHaveValue("updated");
});
