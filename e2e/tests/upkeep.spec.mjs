import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chapterId, titleOf } from "../engine.mjs";
import { expect, test } from "../app.mjs";

test.use({ library: "upkeep" });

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

test("restoring a backup shows what's in it, asks first, and waits for the restart", async ({ page, sapphire }, info) => {
  // A daily backup, made here so the test doesn't wait for the server's own.
  mkdirSync(path.join(sapphire.dataDir, "backups"), { recursive: true });
  const db = new DatabaseSync(path.join(sapphire.dataDir, "sapphire.db"));
  const to = path.join(sapphire.dataDir, "backups", "sapphire-2026-12-20.db");
  rmSync(to, { force: true });
  db.exec(`VACUUM INTO '${to}'`);
  db.close();
  // The test server isn't restarted by anything, so its part is played here.
  let asked = null;
  await page.route("**/api/backups/restore", (route) => {
    asked = route.request().postDataJSON();
    return route.fulfill({ json: { id: "42" } });
  });

  await page.goto("/#/status");
  const row = page.locator(".backupList li").first();
  await row.getByRole("button", { name: /^Restore/ }).click();
  const sheet = page.getByRole("dialog", { name: "Restore a backup" });
  await expect(sheet.getByText(/24 series, [\d,]+ chapters read/)).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("restore.png") });
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  expect(asked).toBeNull();

  await row.getByRole("button", { name: /^Restore/ }).click();
  await sheet.getByRole("button", { name: "Replace my library with this backup" }).click();
  await expect(sheet.getByRole("status")).toContainText("Restoring");
  // Whichever is newest: the server makes its own half a minute after starting.
  expect(asked).toEqual({ place: "main", name: expect.stringMatching(/^sapphire-[\d-]+\.db$/) });
  // Down for a moment, then back with the result: the page reloads.
  const list = await (await page.request.get("/api/backups")).json();
  const back = { ...list, lastRestore: { id: "42", from: "x", at: new Date().toISOString(), ok: true } };
  let tries = 0;
  const reloaded = page.waitForEvent("load");
  await page.route("**/api/backups", (route) => (tries++ === 0 ? route.abort() : route.fulfill({ json: back })));
  await reloaded;
  await expect(sheet).toBeHidden();
});

test("a wrong file is refused before anything happens", async ({ page }) => {
  await page.goto("/#/status");
  await expect(page.getByRole("button", { name: "Restore from a file" })).toBeEnabled();
  await page.getByLabel("Backup file").setInputFiles({ name: "holiday.db", mimeType: "application/octet-stream", buffer: Buffer.from("not a database") });
  await expect(page.getByText("That isn't a Sapphire backup.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
