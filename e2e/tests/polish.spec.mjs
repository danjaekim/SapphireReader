import { expect, test } from "../app.mjs";
import { chapterId } from "../engine.mjs";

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

const inDialog = (page) => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));

test("a pop-up takes focus, keeps Tab inside, closes on Escape and gives focus back", async ({ page }) => {
  await page.goto("/#/library");
  const opener = page.getByRole("button", { name: /shelves/i }).first();
  await opener.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Shelves" });
  await expect(sheet).toBeFocused();
  for (let i = 0; i < 15; i++) {
    await page.keyboard.press(i < 10 ? "Tab" : "Shift+Tab");
    expect(await inDialog(page)).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(opener).toBeFocused();
});

test("Escape in the reader's settings closes them and stays in the chapter", async ({ page }) => {
  await page.goto(`/#/read/1014/${chapterId(1014, 1)}`);
  const gear = page.getByRole("button", { name: "Reading settings" });
  await expect(page.locator(".strip img").first()).not.toHaveClass(/pending/);
  // A tap on the page brings up the bars.
  await page.mouse.click(page.viewportSize().width / 2, 300);
  await gear.click();
  const sheet = page.getByRole("dialog", { name: "Reading settings" });
  await expect(sheet).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(gear).toBeFocused();
  await expect(page).toHaveURL(/#\/read\/1014\//);
});

test("a pop-up that follows another hands focus back to what opened the first", async ({ page }, info) => {
  await page.goto("/#/series/1015");
  const manage = page.getByRole("button", { name: /Manage/ });
  await manage.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Manage series" }).getByRole("button", { name: "Merge", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Merge with another listing" });
  const search = sheet.getByRole("searchbox");
  // On a touch screen the keyboard stays down until you tap the field.
  if (info.project.name === "phone") await expect(sheet).toBeFocused();
  else await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(manage).toBeFocused();
});

test("the PIN pad still takes typed digits, and Escape closes it", async ({ page }, info) => {
  await page.goto("/#/home");
  if (info.project.name === "phone") await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("button", { name: /Debug mode/ }).click();
  const sheet = page.getByRole("dialog", { name: "Debug mode" });
  await expect(sheet).toBeFocused();
  await page.keyboard.type("123");
  await expect(sheet.getByLabel("3 digits entered")).toBeAttached();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  if (info.project.name === "phone") await expect(page.getByRole("button", { name: "Open menu" })).toBeFocused();
});
