import type { Config } from "./config.js";
import { parseDescription } from "./description.js";
import { engineQuery } from "./engine.js";
import { groupHits, listSources, rankByQuery, rawTitleKey, scopedSources, type EngineSource, type Scope, type SearchResult, type SourceHit } from "./search.js";

/**
 * Series the engine already has details for, by the person or circle searched for. A site's own search can miss
 * works its artist page lists (NHentai.xxx leaves out every title with quote marks in it), so the series whose
 * author you tapped could be missing from the results.
 */
const FIELDS = "nodes { id sourceId title thumbnailUrl author artist description }";
const KNOWN_QUERY = `
  query ($name: String!) {
    credited: mangas(first: 200, filter: { or: [{ author: { includesInsensitive: $name } }, { artist: { includesInsensitive: $name } }] }) { ${FIELDS} }
    described: mangas(first: 200, filter: { description: { includesInsensitive: $name } }) { ${FIELDS} }
  }`;

interface StoredSeries {
  id: number;
  sourceId: string | number;
  title: string;
  thumbnailUrl: string | null;
  author: string | null;
  artist: string | null;
  description: string | null;
}

const MAKERS = /^(artists?|authors?|groups?|circles?)$/i;

/** Whether this is by exactly that name (case and punctuation aside), not just a name containing it. */
function madeBy(m: StoredSeries, name: string): boolean {
  const key = rawTitleKey(name);
  if (!key) return false;
  const credits = [m.author, m.artist].filter((n): n is string => !!n);
  const names = [...credits, ...credits.flatMap((n) => n.split(/[,/;&]/))];
  if (names.some((n) => rawTitleKey(n) === key)) return true;
  return !!m.description && parseDescription(m.description, m.title).facets.some((f) => MAKERS.test(f.label) && f.values.some((v) => rawTitleKey(v) === key));
}

/**
 * Adds those series to a search's results. Asks no source site; when the engine can't say, the results are
 * returned as they were. `allow` lets titles marked not 18+ through from 18+ sources.
 */
export async function withKnownBy<T extends SearchResult>(
  config: Config,
  result: T,
  name: string,
  opts: { fetchImpl?: typeof fetch; scope: Scope; only?: (s: EngineSource) => boolean; allow?: (key: string) => boolean; rank?: boolean },
): Promise<T> {
  const { fetchImpl, scope, only, allow, rank = true } = opts;
  try {
    const [data, all] = await Promise.all([
      engineQuery<Record<"credited" | "described", { nodes: StoredSeries[] }>>(config, KNOWN_QUERY, { name }, { fetchImpl, timeoutMs: 5000 }),
      listSources(config, fetchImpl),
    ]);
    const sources = new Map(scopedSources(all, "all", only).map((s) => [s.id, s]));
    const have = new Set(result.groups.flatMap((g) => g.hits.map((h) => h.mangaId)));
    const hits: SourceHit[] = [];
    for (const m of [...data.credited.nodes, ...data.described.nodes]) {
      const source = sources.get(String(m.sourceId));
      if (!source || have.has(m.id) || !madeBy(m, name)) continue;
      have.add(m.id);
      hits.push({ mangaId: m.id, sourceId: source.id, sourceName: source.name, title: m.title, thumbnailUrl: m.thumbnailUrl });
    }
    const fits = (h: SourceHit, key: string) => scope === "all" || sources.get(h.sourceId)!.isNsfw === (scope === "adult") || (scope === "safe" && allow?.(key) === true);
    const extra = groupHits(hits)
      .map((g) => ({ ...g, hits: g.hits.filter((h) => fits(h, g.key)) }))
      .filter((g) => g.hits.length > 0);
    if (extra.length === 0) return result;
    // Copies, since the result may be a remembered one.
    const groups = [...result.groups];
    for (const g of extra) {
      const at = groups.findIndex((x) => x.key === g.key);
      if (at >= 0) groups[at] = { ...groups[at], hits: [...groups[at].hits, ...g.hits] };
      else groups.push(g);
    }
    return { ...result, groups: rank ? rankByQuery(groups, name) : groups };
  } catch {
    return result;
  }
}
