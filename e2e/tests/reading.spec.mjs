import { chapterId, PAGES } from "../engine.mjs";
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
