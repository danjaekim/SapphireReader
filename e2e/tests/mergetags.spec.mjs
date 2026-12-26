import { expect, test } from "../app.mjs";
import { genresOf, titleOf } from "../engine.mjs";

test.use({ library: "mergetags" });

test("a merged series can take its tags from another listing", async ({ page, request }, info) => {
  // Its own pair per project: both can run against the same server.
  const [id, other] = info.project.name === "phone" ? [1012, 1015] : [1013, 1016];
  await request.post(`/api/manga/${id}/merge`, { data: { title: titleOf(other), mangaId: other } });
  const [mine, theirs] = [genresOf(id), genresOf(other)];
  const only = theirs.find((g) => !mine.includes(g));
  const tag = page.locator(".seriesRight .tag", { hasText: only });
  await page.goto(`/#/series/${id}`);
  await expect(page.getByRole("heading", { name: titleOf(id) })).toBeVisible();
  await expect(tag).toHaveCount(0);
  await page.getByRole("button", { name: /Manage/ }).click();
  await page.getByRole("button", { name: "Name, cover, tags…" }).click();
  const tags = page.getByRole("radiogroup", { name: "Tags" });
  const row = tags.getByRole("radio", { name: new RegExp(theirs.join(", ")) });
  await row.click();
  await expect(row).toBeChecked();
  await row.scrollIntoViewIfNeeded();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/mergetags-${info.project.name}.png` });
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(tag.first()).toBeVisible();
});
