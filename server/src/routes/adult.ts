import { type EngineSource, listSources, type Scope, type SearchResult, type SeriesGroup } from "../search.js";
import { classifyAdult } from "../adultcheck.js";
import { newPasskeyName } from "../passkeys.js";
import { AdultGate, clearedCookie, sessionCookie } from "../adult.js";
import { type AppContext } from "./context.js";

export interface Adult {
  withoutMarked: <T extends { groups: SeriesGroup[] }>(result: T, adultPage: boolean) => T;
  adultWithMixed: <T extends SearchResult>(run: MixedRun<T>, early?: (partial: T) => void) => Promise<T>;
}

/** Fetches one side's list; `early` is passed on for the 18+ sources, whose first results needn't wait for the mixed ones. */
type MixedRun<T> = (scope: Scope, only?: (s: EngineSource) => boolean, early?: (partial: T) => void) => Promise<T>;

export function adultRoutes(ctx: AppContext): Adult {
  const { app, config, store, fetchImpl, gate, passkeys } = ctx;

  // Say which of these series should be hidden: ones with a hidden tag, and (while 18+ mode is off)
  // adult series that mixed sites list among ordinary ones. Each answer is worked out once and remembered.
  app.post<{ Body: { items?: unknown } }>("/api/classify", async (req) => {
    const locked = !gate.unlocked(req.headers.cookie);
    const hasHidden = ctx.taste.hiddenTags().length > 0;
    if (!locked && !hasHidden) return { hide: {} };
    const raw = Array.isArray(req.body?.items) ? (req.body!.items as unknown[]) : [];
    const items = raw
      .filter((i): i is { mangaId: number; title: string; sourceId?: string } => typeof i === "object" && i !== null && Number.isInteger((i as { mangaId: unknown }).mangaId) && typeof (i as { title: unknown }).title === "string")
      .slice(0, 30);
    const hide: Record<number, boolean> = {};
    if (items.length === 0) return { hide };
    // Tags first: the adult check below then reuses the tags this reads.
    const tagged = await ctx.taste.withHiddenTags(items.map((i) => i.mangaId)).catch(() => new Set<number>());
    for (const id of tagged) hide[id] = true;
    if (!locked) return { hide };
    const skip = ctx.sources.noCheck();
    const check = items.filter((i) => !hide[i.mangaId] && !(typeof i.sourceId === "string" && skip.has(i.sourceId)));
    if (check.length === 0) return { hide };
    const found = await classifyAdult(store, check, {
      fetchImpl,
      details: async (id) => (await ctx.series.detailsFor(id)).genre ?? [],
    }).catch(() => new Map<number, boolean | null>());
    for (const [id, adult] of found) if (adult === true) hide[id] = true;
    return { hide };
  });

  /**
   * For the 18+ pages: the 18+ sources' results, plus the adult series from mixed sources (the ones
   * with "Check each title" on). Mixed sources' lists are fetched like any other, then only the
   * series found to be adult are kept.
   */
  /** adultWithMixedAll, without the titles you marked not 18+ (they belong on the regular pages). */
  async function adultWithMixed<T extends SearchResult>(run: MixedRun<T>, early?: (partial: T) => void): Promise<T> {
    const safe = store.safeMarkedKeys();
    const without = (r: T): T => (safe.size === 0 ? r : { ...r, groups: r.groups.filter((g) => !safe.has(g.key)) });
    return without(await adultWithMixedAll(run, early && ((r) => early(without(r)))));
  }

  async function adultWithMixedAll<T extends SearchResult>(run: MixedRun<T>, early?: (partial: T) => void): Promise<T> {
    const skip = ctx.sources.noCheck();
    const own = run("adult", undefined, early);
    // Finding the adult series among the mixed sources' takes a look at each new one: the 18+ sources' don't wait for it.
    // (Given a moment first, so a quick answer comes whole.)
    const moment = new Promise((r) => setTimeout(r, 1200).unref());
    if (early) Promise.all([own, moment]).then(([r]) => r.groups.length > 0 && early({ ...r, more: undefined, partial: true, waiting: 1 }), () => undefined);
    const [adultRes, mixed] = await Promise.all([own, run("safe", (s) => !skip.has(s.id)).catch(() => null)]);
    const more = adultRes.more === false && (!mixed || mixed.more === false) ? { more: false } : { more: undefined };
    if (!mixed || mixed.groups.length === 0) return { ...adultRes, ...more };
    const probe = mixed.groups.slice(0, 40);
    const found = await classifyAdult(store, probe.map((g) => ({ mangaId: g.hits[0].mangaId, title: g.title })), {
      fetchImpl,
      details: async (id) => (await ctx.series.detailsFor(id)).genre ?? [],
    }).catch(() => new Map<number, boolean | null>());
    const keep = probe.filter((g) => found.get(g.hits[0].mangaId) === true);
    if (keep.length === 0) return { ...adultRes, ...more, searched: adultRes.searched + mixed.searched };
    // Take turns between the 18+ sources' series and the mixed sources' adult ones.
    const seen = new Set(adultRes.groups.map((g) => g.key));
    const extra = keep.filter((g) => !seen.has(g.key));
    const groups: SeriesGroup[] = [];
    for (let i = 0; i < Math.max(adultRes.groups.length, extra.length); i++) {
      if (i < adultRes.groups.length) groups.push(adultRes.groups[i]);
      if (i < extra.length) groups.push(extra[i]);
    }
    return { ...adultRes, ...more, groups, failed: [...adultRes.failed, ...mixed.failed], searched: adultRes.searched + mixed.searched };
  }

  app.get("/api/adult", async (req) => ({ pinSet: gate.pinSet(), unlocked: gate.unlocked(req.headers.cookie), passkey: passkeys.any() }));

  // Passkeys (Face ID etc.): a way to unlock 18+ mode without typing the PIN. Adding or removing one needs
  // 18+ mode already on (so the PIN); unlocking needs no PIN but the device's own check (Face ID).
  /** The page's own address, which a passkey is tied to. Passkeys only work over https (or localhost). */
  // The browser's own Origin header (or Referer) names the page; PUBLIC_URL isn't used here, since it's often
  // still the LAN http address and only matters for notification links.
  const passkeyOrigin = (req: { headers: Record<string, unknown> }): { origin: string; rpID: string } | null => {
    const raw = typeof req.headers.origin === "string" && req.headers.origin !== "null" ? req.headers.origin : typeof req.headers.referer === "string" ? req.headers.referer : "";
    try {
      const u = new URL(raw);
      const secure = u.protocol === "https:" || u.hostname === "localhost";
      if (!secure) return null;
      return { origin: u.origin, rpID: u.hostname };
    } catch {
      return null;
    }
  };
  const needHttpsFor = (req: { headers: Record<string, unknown> }) => {
    const seen = String(req.headers.origin ?? req.headers.referer ?? "").slice(0, 120) || "no address";
    return `Face ID needs the https address (your Tailscale link), not plain http. The server saw: ${seen}`;
  };
  const openOnly = (req: { headers: { cookie?: string } }) => gate.unlocked(req.headers.cookie);

  app.get("/api/adult/passkeys", async (req, reply) => {
    if (!openOnly(req)) return reply.code(403).send({ error: "Turn on 18+ mode first." });
    return { passkeys: passkeys.list() };
  });
  app.post("/api/adult/passkey/register/options", async (req, reply) => {
    if (!openOnly(req)) return reply.code(403).send({ error: "Turn on 18+ mode first." });
    const rp = passkeyOrigin(req);
    if (!rp) return reply.code(400).send({ error: needHttpsFor(req) });
    return passkeys.registerOptions(rp.rpID);
  });
  app.post<{ Body: { response?: unknown; challenge?: unknown; name?: unknown } }>("/api/adult/passkey/register/verify", async (req, reply) => {
    if (!openOnly(req)) return reply.code(403).send({ error: "Turn on 18+ mode first." });
    const rp = passkeyOrigin(req);
    if (!rp) return reply.code(400).send({ error: needHttpsFor(req) });
    const { response, challenge, name } = req.body ?? {};
    if (!response || typeof response !== "object" || typeof challenge !== "string") return reply.code(400).send({ error: "That didn't look right." });
    const label = typeof name === "string" && name.trim() ? name.trim().slice(0, 60) : newPasskeyName();
    const ok = await passkeys.registerVerify(response as never, challenge, rp.origin, rp.rpID, label);
    if (!ok) return reply.code(400).send({ error: "Couldn't set up Face ID. Try again." });
    return { passkeys: passkeys.list() };
  });
  app.delete<{ Params: { id: string } }>("/api/adult/passkeys/:id", async (req, reply) => {
    if (!openOnly(req)) return reply.code(403).send({ error: "Turn on 18+ mode first." });
    passkeys.remove(req.params.id);
    return { passkeys: passkeys.list() };
  });
  app.post("/api/adult/passkey/login/options", async (req, reply) => {
    const rp = passkeyOrigin(req);
    if (!rp || !passkeys.any()) return reply.code(400).send({ error: rp ? "No Face ID set up yet." : needHttpsFor(req) });
    return passkeys.loginOptions(rp.rpID);
  });
  app.post<{ Body: { response?: unknown; challenge?: unknown } }>("/api/adult/passkey/login/verify", async (req, reply) => {
    const rp = passkeyOrigin(req);
    if (!rp) return reply.code(400).send({ error: needHttpsFor(req) });
    const { response, challenge } = req.body ?? {};
    if (!response || typeof response !== "object" || typeof challenge !== "string") return reply.code(400).send({ error: "That didn't look right." });
    if (!(await passkeys.loginVerify(response as never, challenge, rp.origin, rp.rpID))) return reply.code(403).send({ error: "Face ID didn't match." });
    return reply.header("set-cookie", sessionCookie(gate.open())).send({ pinSet: gate.pinSet(), unlocked: true, passkey: true });
  });

  app.post<{ Body: { pin?: unknown; currentPin?: unknown } }>("/api/adult/pin", async (req, reply) => {
    const { pin, currentPin } = req.body ?? {};
    if (!AdultGate.validPin(pin)) return reply.code(400).send({ error: "A PIN is 4 to 8 digits." });
    // The first PIN can be set by anyone on the network; changing it needs the old one.
    if (gate.pinSet()) {
      const check = typeof currentPin === "string" ? gate.check(currentPin) : "wrong";
      if (check === "locked") return reply.code(429).send({ error: "Too many wrong tries. Wait a few minutes." });
      if (check !== "ok") return reply.code(403).send({ error: "That isn't the current PIN." });
    }
    gate.setPin(pin);
    gate.closeAll();
    return reply.header("set-cookie", sessionCookie(gate.open())).send({ pinSet: true, unlocked: true, passkey: passkeys.any() });
  });

  app.post<{ Body: { pin?: unknown } }>("/api/adult/unlock", async (req, reply) => {
    const pin = req.body?.pin;
    if (typeof pin !== "string" || !gate.pinSet()) return reply.code(400).send({ error: "Set a PIN first." });
    const check = gate.check(pin);
    if (check === "locked") return reply.code(429).send({ error: "Too many wrong tries. Wait a few minutes." });
    if (check !== "ok") return reply.code(403).send({ error: "Wrong PIN." });
    return reply.header("set-cookie", sessionCookie(gate.open())).send({ pinSet: true, unlocked: true, passkey: passkeys.any() });
  });

  app.post("/api/adult/lock", async (req, reply) => {
    gate.close(req.headers.cookie);
    return reply.header("set-cookie", clearedCookie).send({ pinSet: gate.pinSet(), unlocked: false, passkey: passkeys.any() });
  });

  // Your own call on whether a title is 18+: true (18+, e.g. a series on an ordinary source that's
  // really adult), false (not 18+, e.g. a safe series on a mixed source you set to 18+), or null (go
  // by its source again). Anything that would reveal a title (not 18+, or clearing an 18+ mark) needs
  // 18+ mode unlocked.
  app.put<{ Params: { id: string }; Body: { mark?: unknown; on?: unknown } }>("/api/manga/:id/adult", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) return reply.code(400).send({ error: "Bad id." });
    const body = req.body ?? {};
    const mark = "mark" in body ? body.mark : body.on === false ? null : true;
    if (mark !== true && mark !== false && mark !== null) return reply.code(400).send({ error: "mark is true, false or null." });
    if (mark !== true && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    const manga = await ctx.series.detailsFor(id).catch(() => null);
    if (!manga) return reply.code(502).send({ error: "Couldn't read this series from its source." });
    const sources = await listSources(config, fetchImpl).catch(() => []);
    const adultIds = new Set(sources.filter((x) => x.isNsfw).map((x) => x.id));
    const adultNames = new Set(sources.filter((x) => x.isNsfw).map((x) => x.name));
    store.setAdultMark(manga.title, mark, (src) => (!!src.id && adultIds.has(src.id)) || (!!src.name && adultNames.has(src.name)));
    ctx.similar.similarCache.clear();
    return { mark };
  });

  /**
   * Leaves out of a regular page the titles you marked 18+ (they show on the 18+ pages instead). The
   * 18+ pages already leave out the ones you marked not 18+ (adultWithMixed).
   */
  function withoutMarked<T extends { groups: SeriesGroup[] }>(result: T, adultPage: boolean): T {
    if (adultPage) return result;
    const marked = store.adultMarkedKeys();
    return marked.size === 0 ? result : { ...result, groups: result.groups.filter((g) => !marked.has(g.key)) };
  }

  // Mark several titles at once (from a list): 18+ (true), not 18+ (false) or back to their source (null).
  app.put<{ Body: { titles?: unknown; mark?: unknown } }>("/api/adult-marks", async (req, reply) => {
    const titles = Array.isArray(req.body?.titles) ? (req.body!.titles as unknown[]).filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 200) : [];
    const mark = req.body?.mark;
    if (titles.length === 0 || (mark !== true && mark !== false && mark !== null)) return reply.code(400).send({ error: "Needs titles and a mark (true, false or null)." });
    if (mark !== true && !gate.unlocked(req.headers.cookie)) return reply.code(403).send({ error: "18+ mode is locked." });
    const sources = await listSources(config, fetchImpl).catch(() => []);
    const adultIds = new Set(sources.filter((x) => x.isNsfw).map((x) => x.id));
    const adultNames = new Set(sources.filter((x) => x.isNsfw).map((x) => x.name));
    for (const t of titles) store.setAdultMark(t, mark, (src) => (!!src.id && adultIds.has(src.id)) || (!!src.name && adultNames.has(src.name)));
    ctx.similar.similarCache.clear();
    return { marked: titles.length, mark };
  });

  return { withoutMarked, adultWithMixed };
}
