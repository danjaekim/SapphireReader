import { chapterId, LONG, LONG_CHAPTERS, PAGES } from "../engine.mjs";
import { expect, test } from "../app.mjs";

const savedOnDevice = (page, id) =>
  page.evaluate(async (chapter) => {
    const cache = await caches.open("sapphire-offline-v1");
    const pages = (await cache.keys()).filter((r) => /\/api\/(read|dl)\//.test(new URL(r.url).pathname));
    return { pages: pages.length, listed: !!(await cache.match(`/offline/chapter/${chapter}`)) };
  }, id);

test("Saving a chapter to the device fetches three pages at a time", async ({ page }) => {
  const id = chapterId(1014, 1);
  await page.goto(`/#/read/1014/${id}`);
  await expect(page.locator(".strip img").first()).not.toHaveClass(/pending/);
  let running = 0;
  let most = 0;
  await page.route(/\/api\/read\//, async (route) => {
    if (route.request().resourceType() !== "fetch") return route.continue();
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 60));
    running--;
    await route.continue();
  });
  await page.locator(".strip").click({ position: { x: 20, y: 20 } });
  await page.getByRole("button", { name: "Save on this device for offline reading" }).click();
  await expect(page.getByRole("button", { name: "On this device (tap to remove)" })).toBeVisible();
  expect(most).toBe(3);
  expect(await savedOnDevice(page, id)).toEqual({ pages: PAGES, listed: true });
});

test("A page that fails leaves the chapter unsaved, and trying again works", async ({ page }) => {
  const id = chapterId(1015, 1);
  await page.goto(`/#/read/1015/${id}`);
  await expect(page.locator(".strip img").first()).not.toHaveClass(/pending/);
  await page.route(/\/api\/read\/.*\/4(\?|$)/, (route) => (route.request().resourceType() === "fetch" ? route.fulfill({ status: 502 }) : route.continue()));
  await page.locator(".strip").click({ position: { x: 20, y: 20 } });
  await page.getByRole("button", { name: "Save on this device for offline reading" }).click();
  const retry = page.getByRole("button", { name: "Saving failed. Tap to retry." });
  await expect(retry).toBeVisible();
  expect((await savedOnDevice(page, id)).listed).toBe(false);
  await page.unroute(/\/api\/read\/.*\/4(\?|$)/);
  await retry.click();
  await expect(page.getByRole("button", { name: "On this device (tap to remove)" })).toBeVisible();
});

test.describe("A series with 1,200 chapters", () => {
  const rows = (page) => page.locator(".chapters li[data-row]");
  const row = (page, n) => page.locator(`.chapters li:has(a[href="#/read/${LONG}/${chapterId(LONG, n)}"])`);
  /** Scrolls whichever scrolls (the list on a wide screen, the page on a phone) by a share of its height. */
  const scrollList = (page, share) =>
    page.evaluate((to) => {
      const list = document.querySelector(".chapters");
      if (list.scrollHeight > list.clientHeight + 1) list.scrollTop = list.scrollHeight * to;
      else window.scrollTo(0, list.getBoundingClientRect().top + window.scrollY + list.offsetHeight * to);
    }, share);

  test.beforeEach(async ({ page }) => {
    await page.goto(`/#/series/${LONG}`);
    await expect(row(page, LONG_CHAPTERS)).toBeAttached();
  });

  test("draws only the rows near the screen, wherever you scroll", async ({ page }) => {
    expect(await rows(page).count()).toBeLessThan(200);
    const height = () => page.evaluate(() => document.querySelector(".chapters").scrollHeight);
    const before = await height();
    await scrollList(page, 0.5);
    await expect(row(page, 600)).toBeInViewport();
    await scrollList(page, 1);
    await expect(row(page, 1)).toBeAttached();
    expect(await rows(page).count()).toBeLessThan(200);
    // The scrollbar stays honest: gaps are as tall as the rows they replace.
    expect(Math.abs((await height()) - before)).toBeLessThan(before * 0.02);
  });

  test("sort, Find chapter and shift-click over rows that aren't drawn", async ({ page }) => {
    await page.getByRole("button", { name: /^Sorted newest first/ }).click();
    await expect(row(page, 1)).toBeAttached();
    await row(page, 2).getByRole("checkbox").click();
    await scrollList(page, 0.5);
    await expect(row(page, 600)).toBeInViewport();
    await row(page, 600).getByRole("checkbox").click({ modifiers: ["Shift"] });
    await expect(page.getByText("599 selected")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByPlaceholder("Find chapter").fill("777");
    await expect(rows(page)).toHaveCount(1);
    await row(page, 777).locator("a").click();
    await expect(page).toHaveURL(new RegExp(`#/read/${LONG}/${chapterId(LONG, 777)}$`));
  });

  test("Tab keeps moving down past the rows first drawn", async ({ page }) => {
    await rows(page).nth(38).locator("a").focus();
    for (let i = 0; i < 24; i++) await page.keyboard.press("Tab");
    const at = await page.evaluate(() => Number(document.activeElement.closest("[data-row]")?.dataset.row));
    expect(at).toBeGreaterThan(42);
  });
});
