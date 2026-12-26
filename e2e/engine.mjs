// A stand-in for the source engine (Suwayomi): made-up series, chapters and pages, answered from memory.
import http from "node:http";
import { deflateSync, crc32 } from "node:zlib";

export const SOURCES = ["Asura Scans", "MangaFire", "ManhuaUS", "Mangafreak"];
export const CHAPTERS = 30;
export const PAGES = 8;
/** A series with a very long chapter list. */
export const LONG = 1900;
export const LONG_CHAPTERS = 1200;
/** Doujins on an 18+ source, one chapter each: parts of one series listed separately, and another work by the same people. */
const GALLERY = "9";
export const DOUJINS = {
  3000: "[Shiokaze (Minato Ren)] Natsu no Umi | Summer Sea [English]",
  3001: "[Shiokaze (Minato Ren)] Natsu no Umi 2 | Summer Sea 2 [English] [Digital]",
  3002: "[Shiokaze (Minato Ren)] Natsu no Umi 3 | Summer Sea 3 [English]",
  3003: "[Minato Ren] Summer Sea Ch. 4 [English]",
  3004: "[Shiokaze (Minato Ren)] Natsu no Umi After | Summer Sea After [English]",
  3005: "[Shiokaze (Minato Ren)] Natsu no Umi 1-3 | Summer Sea 1-3 [English]",
  3006: "[Shiokaze (Minato Ren)] Natsu no Umi 2 | Summer Sea 2 [English] [Decensored]",
  3007: "[Shiokaze (Minato Ren)] Night at the Harbor [English]",
  3008: "[Shiokaze (Minato Ren)] The Quiet Shore [English]",
  3010: "[Kaede] Paper Lanterns [English]",
  3011: '[Kaede] The "Borrowed" Umbrella [English]',
};
/** These have one chapter just called "Chapter", with no number. */
const unnumbered = (mangaId) => mangaId === 3010 || mangaId === 3011;
const chaptersIn = (mangaId) => (mangaId === LONG ? LONG_CHAPTERS : DOUJINS[mangaId] ? 1 : CHAPTERS);
export const chapterId = (mangaId, number) => mangaId * 10_000 + number;
export const sourceOf = (mangaId) => 1 + (mangaId % SOURCES.length);
const FIRST = ["Iron", "Crimson", "Silent", "Returning", "Hidden", "Broken", "Azure", "Last", "Endless", "Fallen", "Golden", "Night"];
const SECOND = ["Monarch", "Swordsman", "Academy", "Dungeon", "Physician", "Regressor", "Tower", "Emperor", "Hunter", "Alchemist", "Knight", "Library"];
const GENRES = ["Action", "Fantasy", "Murim", "Romance", "Drama", "Comedy", "Isekai", "School Life", "Horror", "System"];
/** Unique for ids 1000 to 1143 and 2000 to 2143. */
export const titleOf = (id) => `The ${FIRST[id % 12]} ${SECOND[Math.floor((id % 1000) / 12) % 12]}${id >= 2000 ? " Returns" : ""}`;
export const genresOf = (id) => GENRES.slice(id % 6, (id % 6) + 4);

/** A plain-coloured but real PNG, so image code has something true to work on. */
function png(width, height, hue) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([(hue * 40) % 256, (x * 255) / width, 120], 1 + x * 3);
  const pixels = Buffer.concat(Array(height).fill(row));
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
const covers = [0, 1, 2, 3, 4, 5].map((i) => png(600, 850, i));
const pages = [0, 1, 2, 3].map((i) => png(800, 1000, i));

const chapters = (mangaId) =>
  Array.from({ length: chaptersIn(mangaId) }, (_, i) => ({
    id: chapterId(mangaId, i + 1),
    name: unnumbered(mangaId) ? "Chapter" : `Chapter ${i + 1}`,
    chapterNumber: unnumbered(mangaId) ? -1 : i + 1,
    uploadDate: String(1.7e12 + i * 86_400_000),
    scanlator: null,
    realUrl: null,
  }));

const manga = (id) => ({
  id,
  sourceId: DOUJINS[id] ? GALLERY : String(sourceOf(id)),
  title: DOUJINS[id] ?? titleOf(id),
  thumbnailUrl: "/thumbnail",
  author: "A. Author",
  artist: "B. Artist",
  description: "A made-up story about a hero who has to start over.",
  genre: genresOf(id),
  status: "ONGOING",
  initialized: true,
  realUrl: "https://example.com/series",
  ...(DOUJINS[id] ? { author: null, artist: null, genre: ["Romance", "Beach"], description: "Groups: Shiokaze\nArtists: Minato Ren\nPages: 8" } : {}),
  ...(unnumbered(id) ? { author: "kaede", description: "Languages: english\nPages: 8" } : {}),
});

function answer(query, v) {
  if (query.includes("aboutServer")) return { aboutServer: { name: "Suwayomi", version: "v2.0.0", buildType: "Stable" } };
  if (query.includes("fetchSourceManga")) {
    const page = v.input.page ?? 1;
    const source = Number(v.input.source);
    const list = Array.from({ length: 12 }, (_, i) => 2000 + (page - 1) * 48 + i * 4 + (source - 1)).filter((id) => id < 2144);
    const wanted = (v.input.query ?? "").toLowerCase();
    if (v.input.source === GALLERY) {
      const found = page > 1 ? [] : Object.entries(DOUJINS).filter(([, t]) => !t.includes('"') && t.toLowerCase().includes(wanted)); // Its search misses titles with quote marks.
      return { fetchSourceManga: { mangas: found.map(([id, title]) => ({ id: Number(id), title, thumbnailUrl: "/thumbnail" })), hasNextPage: false } };
    }
    const mangas = list.filter((id) => titleOf(id).toLowerCase().includes(wanted)).map((id) => ({ id, title: titleOf(id), thumbnailUrl: "/thumbnail" }));
    return { fetchSourceManga: { mangas, hasNextPage: page < 3 } };
  }
  if (query.includes("mangas(")) {
    const nodes = Object.keys(DOUJINS).map((id) => manga(Number(id)));
    const by = (field) => nodes.filter((m) => (m[field] ?? "").toLowerCase().includes(v.name.toLowerCase()));
    return { credited: { nodes: by("author") }, described: { nodes: by("description") } };
  }
  if (query.includes("fetchChapterPages")) {
    const id = v.input.chapterId;
    const at = `/api/v1/manga/${Math.floor(id / 10_000)}/chapter/${id % 10_000}/page/`;
    return { fetchChapterPages: { pages: Array.from({ length: PAGES }, (_, i) => at + i) } };
  }
  if (query.includes("fetchChapters(")) return { fetchChapters: { chapters: chapters(v.input.mangaId) } };
  if (query.includes("fetchManga(")) return { fetchManga: { manga: manga(v.input.id) } };
  if (query.includes("chapters(filter")) return { chapters: { nodes: v.ids.map((id) => ({ id, pageCount: PAGES })) } };
  if (query.includes("chapters(condition")) return { chapters: { nodes: chapters(v.id) } };
  if (query.includes("manga(id")) return { manga: manga(v.id) };
  if (/\bsources\s*\{/.test(query)) {
    return { sources: { nodes: [...SOURCES.map((name, i) => ({ id: String(i + 1), name, lang: "en", isNsfw: false })), { id: GALLERY, name: "Gallery", lang: "en", isNsfw: true }] } };
  }
  return {};
}

/**
 * Starts it on a free port. `delay(kind, variables)` may return milliseconds to wait, for tests of slow sources, and
 * `pageStatus(mangaId)` an error status for a series' pages, for tests of failing ones.
 */
export async function startEngine() {
  const engine = { delay: () => 0, pageStatus: () => 200, url: "", close: () => {} };
  const pause = async (kind, variables = {}) => {
    const ms = engine.delay(kind, variables);
    if (ms) await new Promise((r) => setTimeout(r, ms));
  };
  const server = http.createServer(async (req, res) => {
    const cover = /\/manga\/(\d+)\/thumbnail/.exec(req.url);
    const page = /\/page\/(\d+)/.exec(req.url);
    if (cover || page) {
      await pause(cover ? "cover" : "page");
      const status = page ? engine.pageStatus(Number(/\/manga\/(\d+)\//.exec(req.url)?.[1])) : 200;
      if (status !== 200) {
        res.statusCode = status;
        res.end();
        return;
      }
      res.setHeader("content-type", "image/png");
      res.end(cover ? covers[Number(cover[1]) % covers.length] : pages[Number(page[1]) % pages.length]);
      return;
    }
    let body = "";
    for await (const part of req) body += part;
    const { query = "", variables = {} } = JSON.parse(body || "{}");
    await pause("query", variables);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: answer(query, variables) }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  engine.url = `http://127.0.0.1:${server.address().port}`;
  engine.close = () => {
    server.closeAllConnections();
    server.close();
  };
  return engine;
}
