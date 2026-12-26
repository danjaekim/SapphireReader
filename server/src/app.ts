import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyCompress from "@fastify/compress";
import fastifyStatic from "@fastify/static";
import { AdultGate } from "./adult.js";
import { AnswerCache } from "./answers.js";
import type { Config } from "./config.js";
import { Downloader } from "./downloader.js";
import type { MangaBaka } from "./mangabaka.js";
import { loggerOptions } from "./logging.js";
import { createNotifier } from "./notify.js";
import { Passkeys } from "./passkeys.js";
import { onSeriesTags, setAdultOverrides, type Scope, type SourceReport } from "./search.js";
import { Store } from "./store.js";
import { adultRoutes } from "./routes/adult.js";
import { browseRoutes } from "./routes/browse.js";
import { checksRoutes } from "./routes/checks.js";
import { collectionsRoutes } from "./routes/collections.js";
import { coversRoutes } from "./routes/covers.js";
import { downloadsRoutes } from "./routes/downloads.js";
import { libraryRoutes } from "./routes/library.js";
import { mangabakaRoutes } from "./routes/mangabaka.js";
import { mergesRoutes } from "./routes/merges.js";
import { recsRoutes } from "./routes/recs.js";
import { seriesRoutes } from "./routes/series.js";
import { similarRoutes } from "./routes/similar.js";
import { sourcesRoutes } from "./routes/sources.js";
import { systemRoutes } from "./routes/system.js";
import { tasteRoutes } from "./routes/taste.js";
import type { AppBase, AppContext } from "./routes/context.js";

export { VERSION } from "./routes/context.js";

declare module "fastify" {
  interface FastifyInstance {
    /** Checks every library series for new chapters (and sends alerts). */
    downloader: Downloader;
    runCheck: (pauseMs?: number) => Promise<{ checked: number; failed: number[]; alerts: number }>;
  }
}

export interface AppOptions {
  fetchImpl?: typeof fetch;
  store?: Store;
  /** Stops this process so it starts again (Docker does that); without it a backup can't be restored. */
  restart?: () => void;
  /** MangaBaka client (tests pass one with no spacing between calls). */
  baka?: MangaBaka;
}

export async function buildApp(config: Config, options: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: loggerOptions(config.logLevel), maxParamLength: 1000 });
  // Smaller API and app downloads, which matters most on a phone over Tailscale. Images are left alone.
  await app.register(fastifyCompress, { global: true, threshold: 1024, encodings: ["br", "gzip"] });
  const { fetchImpl } = options;
  const store = options.store ?? new Store(":memory:");
  // Remember the tags of every series looked at, so Similar can learn which tags are telling.
  onSeriesTags((mangaId, tags) => {
    try {
      store.recordSeriesTags(mangaId, tags);
    } catch {
      // Best effort.
    }
  });
  const notify = createNotifier(config, fetchImpl);
  const gate = new AdultGate(store);
  const passkeys = new Passkeys(store);
  const downloader = new Downloader(config, store, join(config.dataDir, "downloads"), fetchImpl, app.log);
  store.requeueInterruptedDownloads();
  downloader.kick();
  app.addHook("onClose", async () => downloader.stop());
  app.decorate("downloader", downloader);
  // A series already known to be 18+ is out of reach while 18+ mode is off: its page, cover, chapter pages and
  // everything else under /api/manga/<id>/... (a stale link, history entry or typed address gets "locked").
  app.addHook("onRequest", async (req, reply) => {
    const m = /^\/api\/(?:manga|read)\/(\d+)(?:[/?]|$)/.exec(req.url);
    if (!m || gate.unlocked(req.headers.cookie) || !store.knownAdult(Number(m[1]))) return;
    return reply.code(403).send({ error: "18+ mode is locked." });
  });
  // 18+ sources are only used while this browser has unlocked 18+ mode.
  const scopeFor = (req: { headers: { cookie?: string } }): Scope => (gate.unlocked(req.headers.cookie) ? "all" : "safe");
  const report: SourceReport = (source, r) => store.recordSource(source.id, source.name, r);
  const answers = new AnswerCache();
  // Which series are 18+, how titles are merged and which sources there are all shape the lists; a change to any
  // of them starts afresh, before the page that made it asks again. (18+ marks are also applied on every read.)
  app.addHook("onSend", async (req) => {
    if (req.method !== "GET" && /^\/api\/(adult-marks|sources|extensions|manga\/\d+\/(adult|merge|version|preferred-version|mangabaka))\b/.test(req.url)) answers.clear();
  });

  // Each file adds its own routes and hands back what the others use.
  const base: AppBase = { app, config, options, fetchImpl, store, notify, gate, passkeys, downloader, scopeFor, report, answers };
  const ctx = base as AppContext;
  ctx.series = seriesRoutes(ctx);
  ctx.system = await systemRoutes(ctx);
  browseRoutes(ctx);
  ctx.taste = tasteRoutes(ctx);
  ctx.adult = adultRoutes(ctx);
  ctx.sources = sourcesRoutes(ctx);
  ctx.recs = recsRoutes(ctx);
  ctx.merges = mergesRoutes(ctx);
  ctx.similar = similarRoutes(ctx);
  ctx.collections = collectionsRoutes(ctx);
  ctx.mangabaka = mangabakaRoutes(ctx);
  downloadsRoutes(ctx);
  ctx.checks = checksRoutes(ctx);
  ctx.library = libraryRoutes(ctx);
  ctx.covers = coversRoutes(ctx);
  // Search needs to know your 18+ choices and merges from the start.
  setAdultOverrides(ctx.sources.loadAdultOverrides());
  ctx.merges.refreshAliases();

  const webDir = resolve(config.webDir);
  if (existsSync(webDir)) {
    await app.register(fastifyStatic, {
      root: webDir,
      cacheControl: false,
      // Built files have content hashes in their names, so they can be cached for good;
      // the page itself and the service worker must always be checked for a new version.
      setHeaders: (reply, path) => {
        reply.header("cache-control", /[\\/]assets[\\/]/.test(path) ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
    // Single-page app: any non-API path serves index.html.
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "not found" });
      return reply.sendFile("index.html");
    });
  }

  return app;
}
