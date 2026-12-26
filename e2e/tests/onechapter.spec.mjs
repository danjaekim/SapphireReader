import { expect, test } from "../app.mjs";
import { chapterId } from "../engine.mjs";

test.use({ library: "onechapter" });

test("A single-chapter series shows the page you're on, on its card and Continue button", async ({ page, isMobile }, info) => {
  const { pinSet } = await (await page.request.get("/api/adult")).json();
  await page.request.post(pinSet ? "/api/adult/unlock" : "/api/adult/pin", { data: { pin: "4321" } });
  if (isMobile) await page.addInitScript(() => sessionStorage.setItem("sapphire.session", "1"));
  await page.request.put("/api/library/3010", { data: { sourceId: "9", sourceName: "Gallery", title: "Paper Lanterns" } });
  const id = chapterId(3010, 1);
  await page.request.put("/api/manga/3010/reader", { data: { mode: "paged", direction: "ltr" } });
  await page.goto(`/#/read/3010/${id}`);
  await expect(page.getByRole("img", { name: "Page 1", exact: true })).toBeVisible();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await expect(async () => {
    const { items } = await (await page.request.get("/api/library")).json();
    expect(items.find((i) => i.mangaId === 3010).pages).toEqual({ read: false, page: 4, of: 8 });
  }).toPass({ timeout: 8000 });
  await page.goto("/#/library?side=adult");
  const card = page.locator(".gridCard").filter({ hasText: "Paper Lanterns" }).first();
  await expect(card).toContainText("Page 4 of 8");
  expect(await card.locator(".bar i").evaluate((i) => i.style.width)).toBe("50%");
  if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/onechapter-${info.project.name}.png` });
  await page.goto("/#/series/3010");
  await expect(page.getByRole("link", { name: "Continue page 4" })).toHaveAttribute("href", `#/read/3010/${id}`);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/onechapter-series-${info.project.name}.png` });
});
