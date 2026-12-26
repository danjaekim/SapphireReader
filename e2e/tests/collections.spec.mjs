import { chapterId } from "../engine.mjs";
import { expect, test } from "../app.mjs";

test.use({ library: "collections" });
test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page, isMobile }) => {
  // The first test sets the PIN; after that it unlocks.
  const { pinSet } = await (await page.request.get("/api/adult")).json();
  await page.request.post(pinSet ? "/api/adult/unlock" : "/api/adult/pin", { data: { pin: "4321" } });
  // Phones start locked when the app is opened fresh; a page already open in this tab doesn't.
  if (isMobile) await page.addInitScript(() => sessionStorage.setItem("sapphire.session", "1"));
});
const shot = async (page, name, info) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}-${info.project.name}.png` });

test("A doujin shows its collection, and the reader goes on to the next part", async ({ page }, info) => {
  await page.goto("/#/series/3001");
  const strip = page.getByRole("region", { name: "Collection" });
  await expect(strip.getByRole("listitem")).toHaveCount(6);
  await expect(strip.locator("[aria-current]")).toContainText("Part 2");
  await expect(strip).toContainText("2 of 5");
  await strip.scrollIntoViewIfNeeded();
  await shot(page, "strip", info);

  await page.goto(`/#/read/3001/${chapterId(3001, 1)}`);
  await expect(page.locator(".strip img").first()).not.toHaveClass(/pending/);
  const go = page.getByRole("button", { name: "Read part 3" });
  await go.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await go.scrollIntoViewIfNeeded();
  await expect(go).toBeVisible();
  await shot(page, "end", info);
  await go.click();
  await expect(page).toHaveURL(new RegExp(`#/read/3002/${chapterId(3002, 1)}$`));
  await expect(page.locator(".strip img").first()).not.toHaveClass(/pending/);
  // The address changes a moment before the page does, so the old part can still be showing here.
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await page.goto("/#/series/3002");
  await expect(strip.getByRole("listitem").filter({ hasText: "Part 2" })).toContainText("Read");
});

test("The collection page can be edited", async ({ page }, info) => {
  await page.goto("/#/series/3000");
  await page.getByRole("region", { name: "Collection" }).getByRole("link", { name: "View all" }).click();
  await expect(page.getByRole("heading", { name: "Summer Sea", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /: Part \d/ })).toBeVisible();
  await page.waitForTimeout(300);
  await shot(page, "page", info);

  await page.getByRole("link", { name: "Edit" }).click();
  const rows = page.locator(".colRows").first().getByRole("listitem");
  const names = () => rows.locator(".colText a").allTextContents();
  await expect(rows).toHaveCount(6);
  const before = await names();
  const grip = rows.nth(3).getByRole("button", { name: /^Move/ });
  await grip.scrollIntoViewIfNeeded();
  const a = await grip.boundingBox();
  const b = await rows.nth(2).boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, a.y - 20, { steps: 4 });
  await page.mouse.move(a.x + a.width / 2, b.y + 8, { steps: 4 });
  await shot(page, "edit", info);
  await page.mouse.up();
  expect(await names()).toEqual([before[0], before[1], before[3], before[2], before[4], before[5]]);

  await rows.nth(4).getByRole("button", { name: /^Remove/ }).click();
  await page.getByRole("button", { name: "Add an entry" }).click();
  const sheet = page.getByRole("dialog", { name: "Add an entry" });
  await expect(sheet).toContainText("More by Minato Ren, Shiokaze");
  await page.waitForTimeout(300);
  await shot(page, "add", info);
  await sheet.getByRole("button", { name: "Add Night at the Harbor" }).click();
  await sheet.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("link", { name: "Edit" })).toBeVisible();
  await expect(page.locator(".colList").first().getByRole("listitem")).toHaveCount(5);
  await expect(page.locator(".colList").first()).toContainText("Night at the Harbor");
  await expect(page.locator(".colList").first()).not.toContainText("After");
  await page.reload();
  await expect(page.locator(".colList").first()).toContainText("Night at the Harbor");

  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Reset to automatic" }).click();
  await expect(page.locator(".colList").first()).toContainText("After");
  await expect(page.locator(".colList").first()).not.toContainText("Night at the Harbor");
});

test("A collection can be started from the Manage sheet", async ({ page }) => {
  await page.goto("/#/series/3008");
  await page.getByRole("button", { name: "Manage series" }).click();
  await page.getByRole("button", { name: "Start a collection" }).click();
  await expect(page.getByRole("heading", { name: "Edit collection" })).toBeVisible();
  await page.getByRole("button", { name: "Add an entry" }).click();
  await page.getByRole("button", { name: "Add Night at the Harbor" }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("link", { name: "Edit" })).toBeVisible();
  await page.goto("/#/series/3007");
  await expect(page.getByRole("region", { name: "Collection" })).toContainText("2 of 2");
});
