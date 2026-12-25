import { CHAPTERS, titleOf } from "../engine.mjs";
import { expect, test } from "../app.mjs";

test.use({ library: "library" });

const cards = (page) => page.locator(".gridCard");
const sheet = (page, name) => page.getByRole("dialog", { name });

test("Library filters by source, tag and reading state, and Back undoes it", async ({ page }) => {
  await page.goto("/#/library");
  await expect(cards(page)).toHaveCount(24);
  await page.getByRole("button", { name: "Sources", exact: true }).click();
  await sheet(page, "Sources").getByRole("button", { name: /^MangaFire/ }).click();
  await sheet(page, "Sources").getByRole("button", { name: "Show results" }).click();
  await expect(cards(page)).toHaveCount(6);
  await expect(page.locator(".gridMeta", { hasText: "MangaFire" })).toHaveCount(6);

  await page.getByRole("button", { name: "Tags", exact: true }).click();
  await sheet(page, "Tags").getByRole("button", { name: /^Murim/ }).click();
  await sheet(page, "Tags").getByRole("button", { name: "Show results" }).click();
  await expect(cards(page)).not.toHaveCount(6);
  const both = await cards(page).count();
  expect(both).toBeGreaterThan(0);
  expect(both).toBeLessThan(6);

  // Opening a series and coming back keeps the filters.
  await page.locator(".gridTitle").first().click();
  await expect(page).toHaveURL(/#\/series\//);
  await page.goBack();
  await expect(cards(page)).toHaveCount(both);
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(cards(page)).toHaveCount(24);
});

test("Library says when nothing matches, with a way back", async ({ page }) => {
  await page.goto("/#/library?show=done");
  await expect(page.getByLabel("Reading state", { exact: true })).toHaveValue("done");
  const all = await cards(page).count();
  expect(all).toBeGreaterThan(0);
  await page.getByPlaceholder("Filter library").fill("no such series");
  await expect(cards(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Show everything" }).click();
  await expect(cards(page)).toHaveCount(24);
});

test("Recently updated puts series with new chapters first", async ({ page }) => {
  await page.goto("/#/library");
  await page.getByLabel("Sort").selectOption("updated");
  // The last one seeded was found last.
  await expect(page.locator(".gridTitle").first()).toHaveText(titleOf(1007));
  await page.reload();
  await expect(page.getByLabel("Sort")).toHaveValue("updated");
});

/** Turns on Select and picks these series (ones no other test here relies on). */
async function select(page, ids) {
  await page.goto("/#/library");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const id of ids) await page.getByRole("button", { name: `Select ${titleOf(id)}`, exact: true }).click();
  await expect(page.getByText(`${ids.length} selected`)).toBeVisible();
}
const saved = async (request, ids) => (await (await request.get("/api/library")).json()).items.filter((i) => ids.includes(i.mangaId));

test("Select mode moves series to a shelf, and Undo moves them back", async ({ page, request }, info) => {
  const ids = [1020, 1021];
  const name = `Later ${info.project.name}`;
  const { id: shelf } = await (await request.post("/api/categories", { data: { name } })).json();
  await select(page, ids);
  await page.getByRole("button", { name: "Shelf", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name }).click();
  await expect(page.getByText(`Moved 2 series to ${name}.`)).toBeVisible();
  expect((await saved(request, ids)).map((i) => i.categories)).toEqual([[shelf], [shelf]]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await saved(request, ids)).map((i) => i.categories)).toEqual([[], []]);
});

test("Select mode marks series read after asking, with the count", async ({ page, request }, info) => {
  const ids = info.project.name === "phone" ? [1022] : [1023];
  await select(page, ids);
  await page.getByRole("button", { name: "Mark read" }).click();
  const ask = page.getByRole("dialog", { name: `Mark ${CHAPTERS} chapters read?` });
  await ask.getByRole("button", { name: "Cancel" }).click();
  expect((await saved(request, ids))[0].unread).toBe(CHAPTERS);
  await page.getByRole("button", { name: "Mark read" }).click();
  await ask.getByRole("button", { name: "Mark read" }).click();
  await expect(page.getByText(`Marked ${CHAPTERS} chapters read in 1 series.`)).toBeVisible();
  expect((await saved(request, ids))[0].unread).toBe(0);
});

test("Select mode queues unread chapters for the NAS", async ({ page, request }, info) => {
  const id = info.project.name === "phone" ? 1006 : 1005;
  await select(page, [id]);
  await page.getByRole("button", { name: "Download", exact: true }).click();
  await page.getByRole("dialog", { name: "Download up to 20 chapters?" }).getByRole("button", { name: "Download" }).click();
  await expect(page.getByText("Added 20 chapters to the NAS downloads.")).toBeVisible();
  await request.delete("/api/downloads/queue");
});

test("Select mode removes series, and Undo brings them back", async ({ page }) => {
  await select(page, [1018, 1019]);
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(cards(page)).toHaveCount(22);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(cards(page)).toHaveCount(24);
});
