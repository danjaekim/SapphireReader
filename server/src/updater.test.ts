import { beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { changelog, clearUpdateCache, detailItems, requestUpdate, updateInfo } from "./updater.js";

const config = { ...loadConfig({}), updateUrl: "http://watchtower:8080", updateToken: "tok" };

beforeEach(clearUpdateCache);

/** A fake GHCR + GitHub: `tags` maps a tag to its digest; `commits` is main's history, newest first. */
function fakeWorld(opts: { tags: Record<string, string>; commits?: string[]; runs?: { status: string; conclusion: string | null }[]; denied?: boolean; revision?: string; created?: string }) {
  return (async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith("https://ghcr.io/token")) return opts.denied ? new Response("{}", { status: 401 }) : new Response(JSON.stringify({ token: "t" }));
    if (u.includes("/blobs/")) return new Response(JSON.stringify({ created: opts.created, config: { Labels: null, Env: ["PATH=/usr/bin", `APP_VERSION=${(opts.revision ?? "").padEnd(40, "0")}`] } }));
    const m = u.match(/ghcr\.io\/v2\/.+\/manifests\/(.+)$/);
    if (m && init?.method !== "HEAD") {
      if (!opts.revision) return new Response(null, { status: 404 });
      // The image index lists the real image and a build-provenance entry.
      if (m[1] === "latest") return new Response(JSON.stringify({ manifests: [{ digest: "sha256:att", platform: { os: "unknown" } }, { digest: "sha256:img", platform: { os: "linux" } }] }));
      return new Response(JSON.stringify({ config: { digest: "sha256:cfg" } }));
    }
    if (m) {
      const d = opts.tags[m[1]];
      return d ? new Response(null, { headers: { "docker-content-digest": d } }) : new Response(null, { status: 404 });
    }
    if (u.includes("/commits?")) return new Response(JSON.stringify((opts.commits ?? []).map((sha) => ({ sha: sha.padEnd(40, "0") }))));
    if (u.includes("/actions/runs")) return new Response(JSON.stringify({ workflow_runs: opts.runs ?? [] }));
    throw new Error(`unexpected request ${u}`);
  }) as unknown as typeof fetch;
}

describe("updater", () => {
  it("turns a commit body into bullet points", () => {
    expect(detailItems(["", "- First thing", "  wrapped on.", "* Second", "", "Co-Authored-By: X"])).toEqual(["First thing wrapped on.", "Second"]);
    expect(detailItems(["", "Opens from Software update. Marks the installed and latest", "versions and what's new."])).toEqual([
      "Opens from Software update.",
      "Marks the installed and latest versions and what's new.",
    ]);
  });

  it("falls back to the commits feed when GitHub's API refuses (rate limit)", async () => {
    const feed = `<feed><entry><id>tag:github.com,2008:Grit::Commit/abcdef1234567</id><updated>2026-12-05T19:00:00Z</updated>
      <content type="html">&lt;pre style=&#39;x&#39;&gt;Liked page

- Tabs for 18+ &amp;amp; more

Co-Authored-By: X &amp;lt;x@y&amp;gt;&lt;/pre&gt;</content></entry></feed>`;
    const f = (async (url: string) => (String(url).endsWith(".atom") ? new Response(feed) : new Response("{}", { status: 403 }))) as unknown as typeof fetch;
    expect(await changelog(config, f)).toEqual([{ version: "abcdef1", at: "2026-12-05T19:00:00Z", summary: "Liked page", details: ["Tabs for 18+ & more"] }]);
  });

  it("builds the changelog from commit messages, dropping trailers", async () => {
    const f = (async () =>
      new Response(
        JSON.stringify([
          { sha: "abcdef1234", commit: { message: "Liked page\n\nTabs for 18+.\n\nCo-Authored-By: X <x@y>", committer: { date: "2026-12-05T19:00:00Z" } } },
          { sha: "1111111999", commit: { message: "Fix padding", committer: { date: "2026-12-05T18:00:00Z" } } },
        ]),
      )) as unknown as typeof fetch;
    expect(await changelog(config, f)).toEqual([
      { version: "abcdef1", at: "2026-12-05T19:00:00Z", summary: "Liked page", details: ["Tabs for 18+."] },
      { version: "1111111", at: "2026-12-05T18:00:00Z", summary: "Fix padding", details: [] },
    ]);
  });

  it("says an update is available when a newer image is published, and names it", async () => {
    const f = fakeWorld({ tags: { latest: "sha256:new", "sha-1111111": "sha256:old", "sha-abcdef1": "sha256:new" }, commits: ["abcdef1", "1111111"] });
    expect(await updateInfo(config, "1111111", f)).toMatchObject({ enabled: true, available: true, latest: "abcdef1", building: false, problem: null });
  });

  it("names the newest image from its own revision label, even when GitHub's commit list can't be read", async () => {
    const f = fakeWorld({ tags: { latest: "sha256:new", "sha-1111111": "sha256:old" }, commits: [], revision: "abcdef1" });
    expect(await updateInfo(config, "1111111", f)).toMatchObject({ available: true, latest: "abcdef1" });
  });

  it("says when the installed and newest images were built", async () => {
    const f = fakeWorld({ tags: { latest: "sha256:new", "sha-1111111": "sha256:old" }, commits: [], revision: "abcdef1", created: "2026-12-05T19:20:00Z" });
    expect(await updateInfo(config, "1111111", f)).toMatchObject({ latestBuilt: "2026-12-05T19:20:00.000Z", currentBuilt: "2026-12-05T19:20:00.000Z" });
  });

  it("says you're up to date when your image is the newest published one", async () => {
    const f = fakeWorld({ tags: { latest: "sha256:x", "sha-abcdef1": "sha256:x" }, commits: ["abcdef1"] });
    expect(await updateInfo(config, "abcdef1", f)).toMatchObject({ available: false, latest: "abcdef1", building: false });
  });

  it("doesn't offer a commit whose image isn't published yet, and notes the build", async () => {
    const f = fakeWorld({
      tags: { latest: "sha256:x", "sha-1111111": "sha256:x" },
      commits: ["2222222", "1111111"],
      runs: [{ status: "in_progress", conclusion: null }],
    });
    expect(await updateInfo(config, "1111111", f)).toMatchObject({ available: false, latest: "1111111", building: true });
  });

  it("reports a failed build", async () => {
    const f = fakeWorld({ tags: { latest: "sha256:x", "sha-1111111": "sha256:x" }, commits: ["2222222", "1111111"], runs: [{ status: "completed", conclusion: "failure" }] });
    expect(await updateInfo(config, "1111111", f)).toMatchObject({ available: false, building: false, problem: "build" });
  });

  it("explains a private package and doesn't guess when it can't tell", async () => {
    expect(await updateInfo(config, "1111111", fakeWorld({ tags: {}, denied: true }))).toMatchObject({ available: null, problem: "private" });
    clearUpdateCache();
    expect(await updateInfo({ ...config, updateGithubToken: "gh" }, "1111111", fakeWorld({ tags: {}, denied: true }))).toMatchObject({ problem: "token" });
    clearUpdateCache();
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await updateInfo(config, "1111111", down)).toMatchObject({ available: null, problem: "offline" });
    clearUpdateCache();
    expect(await updateInfo(config, "dev", fakeWorld({ tags: { latest: "sha256:x" } }))).toMatchObject({ available: null, problem: "version" });
  });

  it("posts to Watchtower with the token and fails when it's unreachable", async () => {
    const seen: { url: string; auth?: string }[] = [];
    const ok = (async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.authorization });
      return new Response("{}");
    }) as unknown as typeof fetch;
    await requestUpdate(config, ok);
    expect(seen[0]).toEqual({ url: "http://watchtower:8080/v1/update", auth: "Bearer tok" });
    const down = (async () => { throw new Error("refused"); }) as unknown as typeof fetch;
    await expect(requestUpdate(config, down)).rejects.toThrow(/Watchtower/);
    await expect(requestUpdate({ ...config, updateUrl: "" }, ok)).rejects.toThrow();
  });
});
