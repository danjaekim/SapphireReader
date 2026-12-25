import { chapterId, titleOf } from "../engine.mjs";
import { expect, test } from "../app.mjs";

test("a failed NAS download says when it tries again, and Retry works", async ({ page, request, engine }, info) => {
  // Its own series per project: both can run against the same server.
  const manga = info.project.name === "phone" ? 1020 : 1021;
  engine.pageStatus = (id) => (id === manga ? 403 : 200);
  await request.post("/api/downloads", {
    data: { mangaId: manga, title: titleOf(manga), sourceId: "1", sourceName: `Test ${manga}`, chapters: [{ id: chapterId(manga, 1), name: "Chapter 1", number: 1 }] },
  });
  await page.goto("/#/downloads");
  const card = page.locator(".dlSeries", { hasText: titleOf(manga) });
  await expect(card.getByText(/trying again at .* \(page \d+ answered 403\)/)).toBeVisible();
  engine.pageStatus = () => 200;
  await card.getByRole("button", { name: "Retry Ch. 1" }).click();
  await expect(card.getByText("1 saved")).toBeVisible();
  await page.screenshot({ path: info.outputPath("downloads.png") });
});
