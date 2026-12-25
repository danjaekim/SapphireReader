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

test("a deleted shelf comes back with Undo", async ({ page, request }, info) => {
  // Its own shelf and series per project: both can run against the same server.
  const manga = info.project.name === "phone" ? 1012 : 1013;
  const name = `Shelf ${info.project.name}`;
  const { id } = await (await request.post("/api/categories", { data: { name } })).json();
  await request.put(`/api/library/${manga}/categories`, { data: { ids: [id] } });
  await page.goto("/#/library");
  await page.getByRole("button", { name: "Edit shelves" }).click();
  const sheet = page.getByRole("dialog", { name: "Shelves" });
  await sheet.getByRole("button", { name: `Delete ${name}` }).click();
  await expect(sheet.getByRole("textbox", { name: `Rename ${name}` })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(sheet.getByRole("textbox", { name: `Rename ${name}` })).toBeVisible();
  await sheet.getByRole("button", { name: "Done" }).click();
  await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
  await expect(page.locator(".gridCard")).toHaveCount(1);
});

test("Downloads says how much room this device has, and warns when it's short", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.storage.estimate = async () => ({ usage: 850e6, quota: 1e9 });
  });
  await page.goto("/#/downloads");
  await expect(page.getByText("Sapphire is using about 850 MB on this device, with about 150 MB still available.")).toBeVisible();
  await expect(page.getByText("Space is running low.")).toBeVisible();
});

test("an Updates row opens the next chapter: the whole row on phones, the button on desktop", async ({ page }, info) => {
  await page.goto("/#/updates");
  const row = page.locator("ul.feed:not(.offers) > li").first();
  await expect(row).toBeVisible();
  if (info.project.name === "phone") {
    await expect(row.getByRole("link")).toHaveCount(1);
    await expect(row.getByText("Open", { exact: true })).toHaveCount(0);
    expect((await row.boundingBox()).height).toBeLessThan(100);
    await row.locator("img").click();
  } else {
    await row.getByRole("link", { name: "Open" }).click();
  }
  await expect(page).toHaveURL(/#\/read\/\d+\/\d+/);
});

test("menu entries have line icons and keep their names", async ({ page }, info) => {
  await page.goto("/#/library");
  const nav = mainNav(page, info);
  await expect(nav.getByRole("link", { name: "Library", exact: true })).toHaveAttribute("aria-current", "page");
  for (const name of ["Home", "Search", "Library", "Discover"]) await expect(nav.getByRole("link", { name, exact: true }).locator("svg.icon")).toHaveCount(1);
  await expect(page.getByText("Discover (18+)")).toHaveCount(0);
});
