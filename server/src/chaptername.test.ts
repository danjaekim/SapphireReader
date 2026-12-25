import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { fetchMangaDetails, fetchStoredManga } from "./search.js";
import { chapterName, onlyNumber } from "../../web/src/util.js";

describe("chapterName", () => {
  it.each([
    ["Ch. 434 - Unholy Night", 434, "Unholy Night"],
    ["Ch. 431 - When There's No Finger Sponge At The Bagging Counter, Things Get Out Of Hand, Nya", 431, "When There's No Finger Sponge At The Bagging Counter, Things Get Out Of Hand, Nya"],
    ["Chapter 137 - Restrain Yourself, Miss Yenika (2)", 137, "Restrain Yourself, Miss Yenika (2)"],
    ["Chapter 12: The Return", 12, "The Return"],
    ["Chapter 012 – The Return", 12, "The Return"],
    ["Chapter 10.5: Extra", 10.5, "Extra"],
    ["Chapter 10. Extra", 10, "Extra"],
    ["Episode 7 The Gate", 7, "The Gate"],
    ["Ep.7 | The Gate", 7, "The Gate"],
    ["#7 - The Gate", 7, "The Gate"],
    ["7 - The Gate", 7, "The Gate"],
    ["Chapter 7(Season Finale)", 7, "(Season Finale)"],
    ["Vol. 3 Ch. 12 - The Return", 12, "Vol. 3 - The Return"],
    // Left as they are.
    ["Chapter 152", 152, "Chapter 152"],
    ["Chapter 12 (2)", 12, "Chapter 12 (2)"],
    ["Chapter 5 - The Return", 105, "Chapter 5 - The Return"],
    ["7 Days", 7, "7 Days"],
    ["100th Night", 100, "100th Night"],
    ["Chapter 5-2", 5, "Chapter 5-2"],
    ["Unholy Night", 434, "Unholy Night"],
    ["Chapter 12 -", 12, "Chapter 12 -"],
  ])("%s", (name, n, out) => expect(chapterName(name, n)).toBe(out));

  it("knows names that are only the number", () => {
    expect(["Chapter 152", "Ch.7", "Ep. 7.5", "12"].every(onlyNumber)).toBe(true);
    expect(onlyNumber("Chapter 7 - The Gate")).toBe(false);
  });
});

describe("the series' address on its source", () => {
  const config = loadConfig({});
  const engine = (realUrl: unknown) =>
    (async (_url: unknown, init?: { body?: unknown }) => {
      const q = String(init?.body ?? "");
      const data = q.includes("manga(id")
        ? { manga: { id: 1, sourceId: "1", title: "T", author: null, artist: null, description: null, genre: [], status: "ONGOING", initialized: true, realUrl } }
        : q.includes("sources") ? { sources: { nodes: [] } } : { fetchManga: { manga: { id: 1 } } };
      return new Response(JSON.stringify({ data }));
    }) as unknown as typeof fetch;

  it("passes on web addresses only", async () => {
    const site = "https://example.com/series/t";
    expect((await fetchMangaDetails(config, 1, engine(site))).url).toBe(site);
    expect((await fetchStoredManga(config, 1, engine(site))).details.url).toBe(site);
    expect((await fetchMangaDetails(config, 1, engine(null))).url).toBeNull();
    expect((await fetchMangaDetails(config, 1, engine("javascript:alert(1)"))).url).toBeNull();
  });
});
