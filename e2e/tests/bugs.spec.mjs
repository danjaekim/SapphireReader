import { chapterId } from "../engine.mjs";
import { expect, test } from "../app.mjs";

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
