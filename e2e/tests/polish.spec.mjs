import { expect, test } from "../app.mjs";

test.use({ library: "polish" });

/** The menu that holds the main links here: the tab bar on phones, the side menu on desktop. */
const mainNav = (page, info) => page.locator(info.project.name === "phone" ? ".tabbar" : ".sidenav nav");

test("the Updates entry counts the rows on the Updates page", async ({ page, request }, info) => {
  const rows = (await (await request.get("/api/updates")).json()).items.length;
  expect(rows).toBeGreaterThan(0);
  await page.goto("/#/home");
  const entry = mainNav(page, info).getByRole("link", { name: `Updates ${rows} series with new chapters` });
  await expect(entry).toBeVisible();
  await expect(entry.locator("[aria-hidden=true]", { hasText: String(rows) })).toBeVisible();
  await entry.click();
  await expect(page.locator("ul.feed:not(.offers) > li")).toHaveCount(rows);
  await page.screenshot({ path: info.outputPath("updates.png") });
});

test("a large number shows as 99+, and none shows nothing", async ({ page }, info) => {
  let count = 120;
  await page.route("**/api/updates/count", (route) => route.fulfill({ json: { count } }));
  await page.goto("/#/home");
  const entry = mainNav(page, info).getByRole("link", { name: /^Updates/ });
  await expect(entry).toContainText("99+");
  count = 0;
  await page.goto("/#/history");
  await expect(entry).toHaveAccessibleName("Updates");
});
