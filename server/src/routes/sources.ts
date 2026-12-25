import { adultOverrideFor, listSources, setAdultOverrides } from "../search.js";
import { genreSupport } from "../browse.js";
import { changeExtension, type ExtensionAction, listExtensions, refreshExtensions } from "../extensions.js";
import { engineFile, engineQuery } from "../engine.js";
import { type AppContext } from "./context.js";

export interface Sources {
  loadAdultOverrides: () => Record<string, boolean>;
  adultSourceOf: (sourceId: string) => Promise<boolean>;
  noCheck: () => Set<string>;
  adultFor: (sourceId: string, title: string) => Promise<boolean>;
}

export function sourcesRoutes(ctx: AppContext): Sources {
  const { app, config, store, fetchImpl, scopeFor, report } = ctx;

  // Which sources get each of their series checked for adult content (the default). Off for ones you've settled.
  const noCheck = (): Set<string> => {
    try {
      return new Set(JSON.parse(store.getSetting("source_nocheck") ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  };
  /** Whether a source is an 18+ one (by the extension's flag or your setting for the source). */
  const adultSourceOf = async (sourceId: string) => (await listSources(config, fetchImpl).catch(() => [])).find((x) => x.id === sourceId)?.isNsfw === true;
  /** Adult or not: your mark on the title wins, otherwise its source decides. */
  const adultFor = async (sourceId: string, title: string) => store.adultMark(title) ?? (await adultSourceOf(sourceId));

  app.put<{ Params: { id: string }; Body: { check?: unknown } }>("/api/sources/:id/check", async (req, reply) => {
    if (typeof req.body?.check !== "boolean") return reply.code(400).send({ error: "Bad request." });
    const skip = noCheck();
    if (req.body.check) skip.delete(req.params.id);
    else skip.add(req.params.id);
    store.setSetting("source_nocheck", JSON.stringify([...skip]));
    return { ok: true };
  });

  app.get("/api/sources/genres", async (req, reply) => {
    try {
      return { sources: await genreSupport(config, { fetchImpl, scope: scopeFor(req) }) };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });

  app.get("/api/extensions", async (req, reply) => {
    try {
      let list = await listExtensions(config, fetchImpl);
      // First visit: the engine hasn't downloaded the repository index yet.
      if (list.length === 0) list = await refreshExtensions(config, fetchImpl);
      return { extensions: list };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });

  app.post("/api/extensions/refresh", async (req, reply) => {
    try {
      return { extensions: await refreshExtensions(config, fetchImpl) };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Couldn't refresh the extension list." });
    }
  });

  app.post<{ Params: { pkg: string; action: string } }>("/api/extensions/:pkg/:action", async (req, reply) => {
    const { pkg, action } = req.params;
    if (!/^[A-Za-z0-9_.]+$/.test(pkg) || !["install", "update", "uninstall"].includes(action)) {
      return reply.code(400).send({ error: "Bad request." });
    }
    try {
      return { extension: await changeExtension(config, pkg, action as ExtensionAction, fetchImpl) };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: `Couldn't ${action} that extension: ${err instanceof Error ? err.message : "engine error"}` });
    }
  });

  // Installed sources with how reliably each has answered lately.
  function loadAdultOverrides(): Record<string, boolean> {
    try {
      const v = JSON.parse(store.getSetting("source_adult") ?? "{}") as Record<string, unknown>;
      return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "boolean")) as Record<string, boolean>;
    } catch {
      return {};
    }
  }

  app.get("/api/sources", async (req, reply) => {
    try {
      const health = new Map(store.sourceHealth().map((h) => [h.sourceId, h]));
      const seen = new Set<string>();
      const skipCheck = noCheck();
      const sources = (await listSources(config, fetchImpl))
        .filter((s) => (s.lang === "en" || s.lang === "all") && s.name !== "Local source")
        .filter((s) => !seen.has(s.id) && !!seen.add(s.id))
        .map((s) => ({ ...s, adultOverride: adultOverrideFor(s.id), health: health.get(s.id) ?? null, hidden: false, checkTitles: !skipCheck.has(s.id) }));
      return { sources };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });

  // Mark a source as 18+ (or not) by hand, when the extension's own flag is wrong. null goes back to the extension's flag.
  app.put<{ Params: { id: string }; Body: { adult?: unknown } }>("/api/sources/:id/adult", async (req, reply) => {
    const adult = req.body?.adult;
    if (adult !== true && adult !== false && adult !== null) return reply.code(400).send({ error: "Bad request." });
    const map = loadAdultOverrides();
    if (adult === null) delete map[req.params.id];
    else map[req.params.id] = adult;
    store.setSetting("source_adult", JSON.stringify(map));
    setAdultOverrides(map);
    return { ok: true };
  });

  // Asks each source for its popular list, timing the answer, so health is current.
  app.post("/api/sources/check", async (req, reply) => {
    try {
      const sources = (await listSources(config, fetchImpl)).filter((s) => s.lang === "en" || s.lang === "all");
      await Promise.all(
        sources.map(async (s) => {
          const started = Date.now();
          try {
            await engineQuery(
              config,
              `mutation ($input: FetchSourceMangaInput!) { fetchSourceManga(input: $input) { mangas { id } } }`,
              { input: { source: s.id, type: "POPULAR", page: 1 } },
              { fetchImpl, timeoutMs: 15000 },
            );
            report(s, { ok: true, ms: Date.now() - started });
          } catch (err) {
            report(s, { ok: false, ms: Date.now() - started, error: err instanceof Error ? err.message : "unknown error" });
          }
        }),
      );
      return { ok: true };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "The source engine isn't answering." });
    }
  });

  const iconPaths = new Map<string, string>();
  // Extension icons, also through Sapphire. Only plain apk file names are passed on to the engine.
  app.get<{ Params: { apk: string } }>("/api/extension-icon/:apk", async (req, reply) => {
    if (!/^[\w.-]+\.apk$/.test(req.params.apk)) return reply.code(400).send({ error: "Bad name." });
    try {
      // Use the path the engine itself reports; fall back to the classic one.
      let path = iconPaths.get(req.params.apk);
      if (!path) {
        for (const x of await listExtensions(config, fetchImpl)) if (x.apkName && x.iconUrl && (x.iconUrl.startsWith("/") || x.iconUrl.startsWith("https://"))) iconPaths.set(x.apkName, x.iconUrl);
        path = iconPaths.get(req.params.apk) ?? `/api/v1/extension/icon/${req.params.apk}`;
      }
      // Installed extensions' icons live in the engine; ones not installed yet point at the extension repo.
      const res = path.startsWith("https://")
        ? await (fetchImpl ?? fetch)(path, { signal: AbortSignal.timeout(15000) })
        : await engineFile(config, path, fetchImpl);
      if (!res.ok) return reply.code(404).send({ error: "No icon." });
      return reply
        .header("content-type", res.headers.get("content-type") ?? "image/png")
        .header("cache-control", "public, max-age=604800")
        .send(Buffer.from(await res.arrayBuffer()));
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: "Icon unavailable." });
    }
  });

  return { loadAdultOverrides, adultSourceOf, noCheck, adultFor };
}
