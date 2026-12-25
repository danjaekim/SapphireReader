import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { asCover, type Cover, COVER_WIDTHS, CoverCache } from "../covers.js";
import { mimeForFile } from "../downloader.js";
import { engineFile } from "../engine.js";
import { primaryCover, seenTitle } from "../search.js";
import type { AppContext } from "./context.js";

export function coversRoutes(ctx: AppContext) {
  const { app, config, store, fetchImpl, downloader } = ctx;

  // Covers are served through Sapphire so the engine never needs to be reachable from devices. `w` asks for a
  // small copy (made once and kept, see covers.ts); without it you get the picture as the site has it.
  const covers = new CoverCache(join(config.dataDir, "covers"));
  async function fullCover(id: number): Promise<Cover | null> {
    const local = downloader.coverFile(id);
    if (local) return asCover(await readFile(local), mimeForFile(local));
    const res = await engineFile(config, `/api/v1/manga/${id}/thumbnail`, fetchImpl);
    return res.ok ? asCover(Buffer.from(await res.arrayBuffer()), res.headers.get("content-type") ?? "image/jpeg") : null;
  }
  app.get<{ Params: { id: string }; Querystring: { raw?: string; w?: string } }>("/api/manga/:id/thumbnail", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    const width = COVER_WIDTHS.find((w) => String(w) === req.query.w);
    // A merged series is shown with its primary listing's cover.
    const known = store.knownTitle(id) ?? seenTitle(id);
    const primary = known && req.query.raw !== "1" ? primaryCover(known) : null;
    if (primary !== null && primary !== id) return reply.header("cache-control", "no-cache").redirect(`/api/manga/${primary}/thumbnail${width ? `?w=${width}` : ""}`);
    try {
      const cover = width ? await covers.get(id, width, () => fullCover(id)) : await fullCover(id);
      if (!cover) return reply.code(404).send({ error: "No cover." });
      const etag = `"${cover.tag}"`;
      reply
        .header("etag", etag)
        // A day without asking; after that the browser asks whether it changed, which costs next to nothing. Covers of
        // 18+ series are asked for every time, so the browser's own copy can't show one while 18+ mode is locked.
        .header("cache-control", store.knownAdult(id) ? "private, no-cache" : "private, max-age=86400");
      if (req.headers["if-none-match"] === etag) return reply.code(304).send();
      return reply.header("content-type", cover.type).send(cover.bytes);
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Cover unavailable." });
    }
  });
}
