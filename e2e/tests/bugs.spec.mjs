import { chapterId } from "../engine.mjs";
import { expect, test } from "../app.mjs";

test.use({ library: "bugs" });

const card = (page, id) => page.locator(".gridCard").filter({ has: page.locator(`a.gridTitle[href="#/series/${id}"]`) }).first().locator("a.gridCover");

for (const name of ["home", "library"]) {
  test(`Continue reading on ${name} opens the next unread chapter`, async ({ page }) => {
    await page.goto(`/#/${name}`);
    await card(page, 1002).click();
    await expect(page).toHaveURL(new RegExp(`#/read/1002/${chapterId(1002, 11)}$`));
    await expect(page.getByText("Ch. 11").or(page.getByText("Chapter 11")).first()).toBeAttached();
  });

  test(`Continue reading on ${name} reopens a half-read chapter`, async ({ page, request }) => {
    const half = { chapterId: chapterId(1003, 11), chapterNumber: 11, chapterName: "Chapter 11", pageIndex: 3, pageOffset: 0, finished: false };
    await request.put("/api/progress/1003", { data: half });
    await page.goto(`/#/${name}`);
    await card(page, 1003).click();
    await expect(page).toHaveURL(new RegExp(`#/read/1003/${half.chapterId}$`));
  });
}

test("Progress read while the server restarts isn't lost", async ({ page, request }) => {
  let down = true;
  await page.route("**/api/progress/**", (r) => (down ? r.fulfill({ status: 502, contentType: "text/plain", body: "bad gateway" }) : r.continue()));
  await page.route("**/api/health", (r) => (down ? r.fulfill({ status: 502, contentType: "text/plain", body: "bad gateway" }) : r.continue()));
  const id = chapterId(1014, 1);
  await page.goto(`/#/read/1014/${id}`);
  await expect(page.locator(".strip img").first()).not.toHaveClass(/pending/);
  const waiting = () => page.evaluate(() => JSON.parse(localStorage.getItem("sapphire.pending") ?? "[]").filter((p) => p.body.finished).length);
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    expect(await waiting()).toBe(1);
  }).toPass();
  down = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(async () => (await (await request.get("/api/manga/1014/saved")).json()).readChapterIds).toContain(id);
  await expect.poll(waiting).toBe(0);
});

test("A page that crashes shows an error screen, and other pages still open", async ({ page }) => {
  await page.route("**/api/home", (r) => r.fulfill({ json: { libraryCount: 1 } }));
  await page.goto("/#/home");
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  await page.evaluate(() => (window.location.hash = "#/library"));
  await expect(page.locator(".gridCard").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload" })).toHaveCount(0);
});

test("Resuming stays on your page while earlier pages load (no scroll anchoring, like older iPhones)", async ({ page, request }) => {
  const id = chapterId(1015, 4);
  await request.put("/api/progress/1015", { data: { chapterId: id, chapterNumber: 4, chapterName: "Chapter 4", pageIndex: 5, pageOffset: 0.5, finished: false } });
  await page.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "* { overflow-anchor: none !important; }";
      document.head.append(style);
    }),
  );
  // The saved page arrives first, the ones above it afterwards.
  await page.route(/\/api\/read\/1015\/.*\/(\d+)/, async (r) => {
    const n = Number(/\/(\d+)(?:\?|$)/.exec(r.request().url())[1]);
    await new Promise((f) => setTimeout(f, n === 5 ? 0 : 500 + n * 150));
    await r.continue();
  });
  const place = () =>
    page.evaluate(() => {
      const r = document.querySelectorAll(".strip img")[5]?.getBoundingClientRect();
      return r ? Math.round((-r.top / r.height) * 100) : null;
    });
  await page.goto(`/#/read/1015/${id}`);
  await expect.poll(place).toBe(50);
  await expect(page.locator(".strip img").nth(4)).not.toHaveClass(/pending/);
  await expect(page.locator(".strip img").nth(0)).not.toHaveClass(/pending/);
  await page.waitForTimeout(300);
  expect(await place()).toBe(50);
  // Your own scrolling wins from then on.
  await page.mouse.move(200, 300);
  await page.mouse.wheel(0, 400);
  await expect.poll(place).not.toBe(50);
});

test("Home shows tidy titles and the furthest chapter you've read", async ({ page }) => {
  await page.route("**/api/home", async (r) => {
    const res = await r.fetch();
    const data = await res.json();
    Object.assign(data.continueReading[0], { mangaId: 1001, title: "[Artist] A Tidy Name [English] [Digital]", readThrough: 20, latestNumber: 30 });
    await r.fulfill({ response: res, json: data });
  });
  await page.goto("/#/home");
  const card = page.locator(".gridCard").first();
  await expect(card.locator(".gridTitle")).toHaveText("A Tidy Name");
  await expect(card).toContainText("Ch. 20 of 30");
});

test("A failed library change or check says so", async ({ page }) => {
  await page.route("**/api/library/**", (r) => (r.request().method() === "GET" ? r.continue() : r.fulfill({ status: 500, json: { error: "no" } })));
  await page.goto("/#/series/2005");
  await page.getByRole("button", { name: "Add to library" }).first().click();
  await expect(page.getByText("Couldn't add it to your library")).toBeVisible();
  await page.goto("/#/updates");
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByText("Couldn't check for new chapters")).toBeVisible();
});
