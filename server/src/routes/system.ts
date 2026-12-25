import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkEngine } from "../engine.js";
import { changelog, clearUpdateCache, requestUpdate, updateInfo } from "../updater.js";
import { clearEngineUpdateCache, engineUpdateInfo, requestEngineUpdate } from "../engineupdate.js";
import { backupName } from "../backup.js";
import { restoreRoutes } from "../restore.js";
import { anilistSearch, anilistSetProgress, anilistViewer } from "../tracker.js";
import { type AppContext, VERSION } from "./context.js";

export interface System {
  syncTrackers: (mangaId: number, chapterNumber: number) => Promise<void>;
}

export async function systemRoutes(ctx: AppContext): Promise<System> {
  const { app, config, options, store, fetchImpl, notify, gate } = ctx;

  app.get("/api/health", async () => ({ ok: true, name: "sapphire", version: VERSION }));

  app.get("/api/status", async () => ({
    server: { ok: true, version: VERSION },
    engine: await checkEngine(config, fetchImpl),
    alerts: { enabled: notify !== null, everyHours: config.checkIntervalHours },
  }));

  // ?refresh=1 skips the 10-minute memory of GitHub's answer, for the "Check for updates" button.
  app.get<{ Querystring: { refresh?: string } }>("/api/update", async (req) => {
    if (req.query.refresh === "1") clearUpdateCache();
    return { ...(await updateInfo(config, VERSION, fetchImpl ?? fetch)), current: VERSION };
  });

  // When an update didn't start, the launcher (launch.mjs) runs the previous version and leaves the error here.
  app.get("/api/startup-problem", async () => {
    if (process.env.SAPPHIRE_FALLBACK !== "1") return { problem: null };
    try {
      const p = JSON.parse(readFileSync(`${config.dataDir}/startup-problem.json`, "utf8")) as Record<string, unknown>;
      return { problem: { at: String(p.at ?? ""), failedBuilt: String(p.failedBuilt ?? ""), error: String(p.error ?? "") } };
    } catch {
      return { problem: { at: "", failedBuilt: "", error: "" } };
    }
  });

  // What changed in each version (one per commit on main), with the installed one marked.
  app.get("/api/changelog", async (req, reply) => {
    try {
      return { current: VERSION, entries: await changelog(config, fetchImpl ?? fetch) };
    } catch (err) {
      req.log.warn(err);
      return reply.code(502).send({ error: `Couldn't load the changelog: ${err instanceof Error ? err.message : "GitHub didn't answer"}.` });
    }
  });

  // The engine (Suwayomi) has its own version and its own update button.
  app.get<{ Querystring: { refresh?: string } }>("/api/engine-update", async (req) => {
    if (req.query.refresh === "1") clearEngineUpdateCache();
    const status = await checkEngine(config, fetchImpl);
    return engineUpdateInfo(config, status.reachable ? status.version : undefined, fetchImpl ?? fetch);
  });

  app.post("/api/engine-update", async (_req, reply) => {
    try {
      await requestEngineUpdate(config, fetchImpl ?? fetch);
      return reply.code(202).send({ started: true });
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : "Couldn't start the engine update." });
    }
  });

  app.post("/api/update", async (_req, reply) => {
    try {
      await requestUpdate(config, fetchImpl ?? fetch);
      return reply.code(202).send({ started: true });
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : "Couldn't start the update." });
    }
  });

  // A copy of the whole library, progress and settings, for safekeeping. Includes the 18+ PIN
  // hash and the 18+ library, so it needs the lock open.
  app.get("/api/backup", async (req, reply) => {
    if (!gate.unlocked(req.headers.cookie) && gate.pinSet()) {
      return reply.code(403).send({ error: "Turn on 18+ mode (PIN) first: backups include your 18+ library." });
    }
    const file = join(tmpdir(), `sapphire-export-${Date.now()}.db`);
    try {
      store.backupTo(file);
      const bytes = readFileSync(file);
      return reply
        .header("content-type", "application/octet-stream")
        .header("content-disposition", `attachment; filename="${backupName()}"`)
        .send(bytes);
    } finally {
      rmSync(file, { force: true });
    }
  });

  // In its own scope: it accepts file uploads, which no other route should.
  await app.register(async (scope) =>
    restoreRoutes(scope, { store, dirs: config, open: (req) => gate.unlocked(req.headers.cookie) || !gate.pinSet(), restart: options.restart }),
  );

  // ---- Trackers (AniList) ----
  app.get("/api/trackers", async () => ({
    anilist: { connected: store.getSetting("anilist_token") !== null, user: store.getSetting("anilist_user") },
  }));

  app.put<{ Body: { token?: unknown } }>("/api/trackers/anilist", async (req, reply) => {
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    if (!/^[\w.-]{20,}$/.test(token)) return reply.code(400).send({ error: "That doesn't look like an AniList token." });
    try {
      const user = await anilistViewer(token, fetchImpl);
      store.setSetting("anilist_token", token);
      store.setSetting("anilist_user", user);
      return { anilist: { connected: true, user } };
    } catch (err) {
      return reply.code(400).send({ error: `AniList didn't accept that token: ${err instanceof Error ? err.message : "unknown error"}` });
    }
  });

  app.delete("/api/trackers/anilist", async () => {
    store.deleteSetting("anilist_token");
    store.deleteSetting("anilist_user");
    return { anilist: { connected: false, user: null } };
  });

  app.get<{ Querystring: { q?: string } }>("/api/trackers/anilist/search", async (req, reply) => {
    const q = (req.query.q ?? "").trim();
    if (q.length < 2) return reply.code(400).send({ error: "Type at least 2 characters." });
    try {
      return { matches: await anilistSearch(q, fetchImpl) };
    } catch (err) {
      return reply.code(502).send({ error: `AniList search failed: ${err instanceof Error ? err.message : "unknown error"}` });
    }
  });

  app.get<{ Params: { id: string } }>("/api/manga/:id/tracking", async (req) => ({
    anilist: store.getTrackerLink(Number(req.params.id), "anilist"),
  }));

  app.put<{ Params: { id: string }; Body: { mediaId?: unknown; title?: unknown } }>("/api/manga/:id/tracking", async (req, reply) => {
    const id = Number(req.params.id);
    const { mediaId, title } = req.body ?? {};
    if (!Number.isInteger(id) || !Number.isInteger(mediaId) || typeof title !== "string") return reply.code(400).send({ error: "Bad request." });
    store.setTrackerLink(id, "anilist", mediaId as number, title);
    return { anilist: store.getTrackerLink(id, "anilist") };
  });

  app.delete<{ Params: { id: string } }>("/api/manga/:id/tracking", async (req) => {
    store.removeTrackerLink(Number(req.params.id), "anilist");
    return { anilist: null };
  });

  // Pushes a finished chapter to AniList. Fire and forget: reading never waits on, or fails because of, a tracker.
  async function syncTrackers(mangaId: number, chapterNumber: number): Promise<void> {
    const token = store.getSetting("anilist_token");
    const link = store.getTrackerLink(mangaId, "anilist");
    if (!token || !link || chapterNumber < 1 || Math.floor(chapterNumber) <= link.syncedProgress) return;
    try {
      await anilistSetProgress(token, link.mediaId, chapterNumber, fetchImpl);
      store.markTrackerSynced(mangaId, "anilist", Math.floor(chapterNumber));
    } catch (err) {
      app.log.warn(err, "couldn't update AniList");
    }
  }

  app.post("/api/notify/test", async (_req, reply) => {
    if (!notify) return reply.code(400).send({ error: "Alerts aren't set up. Set NTFY_URL on the Sapphire container." });
    try {
      await notify({ title: "Sapphire", message: "Test alert. Push notifications are working.", click: config.publicUrl || undefined });
      return { ok: true };
    } catch (err) {
      return reply.code(502).send({ error: `Couldn't reach ntfy: ${err instanceof Error ? err.message : "unknown error"}` });
    }
  });

  return { syncTrackers };
}
