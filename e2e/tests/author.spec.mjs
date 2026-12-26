import { expect, test } from "../app.mjs";

test.use({ library: "author" });

test("An author's name finds the series you came from, and unnumbered chapters aren't a failure", async ({ page, isMobile }, info) => {
  const { pinSet } = await (await page.request.get("/api/adult")).json();
  await page.request.post(pinSet ? "/api/adult/unlock" : "/api/adult/pin", { data: { pin: "4321" } });
  if (isMobile) await page.addInitScript(() => sessionStorage.setItem("sapphire.session", "1"));
  await page.goto("/#/series/3011");
  await page.getByRole("link", { name: "kaede", exact: true }).first().click();
  await expect(page).toHaveURL(/#\/search\?q=kaede/);
  const cards = page.locator(".gridCard:not(.skelItem)");
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: "Borrowed" })).toContainText("1 chapter · Gallery");
  await expect(cards.filter({ hasText: "Paper Lanterns" })).toContainText("1 chapter · Gallery");
  await expect(page.getByText("couldn't load")).toHaveCount(0);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/author-${info.project.name}.png` });
});
