// Starts Sapphire, and keeps it reachable when an update won't start.
//
// 1. Runs this version (dist/index.js) and waits for /api/health to answer.
// 2. If it crashes or doesn't answer within STARTUP_TIMEOUT_MS, saves the error to
//    <DATA_DIR>/startup-problem.json and runs the previous version, which every image carries in
//    /app/previous (copied from the image it replaced). The app shows a banner with the error.
// 3. If there's no previous version or it fails too, serves a small rescue page on the same port with
//    the error and an "Update now" button (asks Watchtower for the newest image), so nothing needs UGOS.
//
// Plain JavaScript with no dependencies on purpose: it must work even when the app itself is broken.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PREVIOUS = process.env.PREVIOUS_DIR ?? join(HERE, "previous");
const DATA = process.env.DATA_DIR ?? "./data";
const PORT = Number(process.env.PORT ?? 8080);
const PROBLEM = join(DATA, "startup-problem.json");
const STARTUP_MS = Number(process.env.STARTUP_TIMEOUT_MS ?? 120_000);

let current = null;
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    if (current) current.kill(sig);
    else process.exit(0);
  });
}

function healthy() {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port: PORT, path: "/api/health", timeout: 2000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

/** Runs one version; resolves once it answers /api/health, or with the output's tail when it doesn't. */
function run(dir, env) {
  return new Promise((resolve) => {
    let tail = "";
    const keep = (chunk, out) => {
      out.write(chunk);
      tail = (tail + chunk.toString()).slice(-6000);
    };
    const child = spawn(process.execPath, ["dist/index.js"], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
    current = child;
    child.stdout.on("data", (c) => keep(c, process.stdout));
    child.stderr.on("data", (c) => keep(c, process.stderr));
    let done = false;
    let up = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      up = result.ok;
      clearInterval(poll);
      clearTimeout(limit);
      resolve(result);
    };
    child.on("exit", (code, signal) => {
      if (!done) finish({ ok: false, error: tail.trim() || `Exited with code ${code ?? signal}.` });
      // Once running, its exit is ours: Docker's restart policy starts everything again.
      else if (up) process.exit(code ?? 1);
    });
    const poll = setInterval(async () => {
      if (await healthy()) finish({ ok: true });
    }, 1000);
    const limit = setTimeout(() => {
      finish({ ok: false, error: `${tail.trim()}\n\nDidn't answer within ${Math.round(STARTUP_MS / 1000)} seconds.`.trim() });
      child.kill("SIGKILL");
    }, STARTUP_MS);
  });
}

/** The last useful part of the output: from the first line that looks like the error, without Node's warnings. */
function trimError(text) {
  const lines = text.split("\n").filter((l) => !/ExperimentalWarning|--trace-warnings|FSTDEP\d+/.test(l));
  const at = lines.findIndex((l) => /Error|error|file:\/\//.test(l));
  return (at >= 0 ? lines.slice(at) : lines).join("\n").trim().slice(0, 3000);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function writeProblem(problem) {
  try {
    writeFileSync(PROBLEM, JSON.stringify(problem, null, 2));
  } catch (err) {
    console.error("Couldn't save the startup problem:", err);
  }
}

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Last resort: a page on the app's port with the error and an Update now button. */
function rescue(problem) {
  const page = () => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sapphire couldn't start</title>
<style>body{font:15px system-ui,sans-serif;background:#0b1020;color:#e6e9f2;margin:0;padding:24px}main{max-width:720px;margin:auto}
pre{background:#151b2e;padding:12px;border-radius:8px;overflow:auto;white-space:pre-wrap;font-size:12px}
button{background:#3b82f6;color:#fff;border:0;border-radius:8px;padding:10px 16px;font-size:15px}p.m{color:#9aa3b8}</style>
<main><h1>Sapphire couldn't start</h1>
<p>The latest version failed to start${problem.previousFailed ? ", and so did the previous one" : ""}. Once a fixed version is out, press Update now (or wait for the automatic update).</p>
<p class="m">Failed version built ${escape(problem.failedBuilt || "unknown")}.</p>
<p><button id="u">Update now</button> <span id="s" class="m"></span></p>
<pre>${escape(problem.error)}</pre></main>
<script>document.getElementById("u").onclick=async()=>{const s=document.getElementById("s");s.textContent="Asking for the update…";
try{const r=await fetch("/rescue/update",{method:"POST"});const j=await r.json();s.textContent=j.message;if(r.ok)setTimeout(()=>location.reload(),60000)}catch{s.textContent="Couldn't reach the update service."}}</script>`;
  http
    .createServer(async (req, res) => {
      if (req.method === "POST" && req.url === "/rescue/update") {
        const url = (process.env.UPDATE_URL ?? "").replace(/\/+$/, "");
        const token = process.env.UPDATE_TOKEN ?? "";
        let status = 502;
        let message = "Update now isn't set up (UPDATE_URL and UPDATE_TOKEN); pull the new image from the Docker app.";
        if (url && token) {
          // Watchtower answers only once it has replaced this container, so the request isn't waited for.
          fetch(`${url}/v1/update`, { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
          const up = await fetch(`${url}/`, { signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
          status = up ? 202 : 502;
          message = up ? "Updating. This page reloads in a minute." : "Couldn't reach the update service (Watchtower).";
        }
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ message }));
        return;
      }
      if (req.url === "/api/health") {
        res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, rescue: true }));
        return;
      }
      res.writeHead(503, { "content-type": "text/html; charset=utf-8" }).end(page());
    })
    .listen(PORT, process.env.HOST ?? "0.0.0.0", () => console.error(`Rescue page on port ${PORT}.`));
}

const first = await run(HERE, { ...process.env, SAPPHIRE_FALLBACK: "" });
if (first.ok) {
  rmSync(PROBLEM, { force: true });
} else {
  console.error("This version didn't start; trying the previous one.");
  const problem = {
    at: new Date().toISOString(),
    failedVersion: process.env.APP_VERSION ?? "",
    failedBuilt: process.env.APP_BUILT ?? "",
    error: trimError(first.error),
  };
  const prev = readJson(join(PREVIOUS, "version.json")) ?? {};
  let second = { ok: false };
  if (existsSync(join(PREVIOUS, "dist", "index.js"))) {
    writeProblem({ ...problem, fallback: true });
    second = await run(PREVIOUS, {
      ...process.env,
      SAPPHIRE_FALLBACK: "1",
      APP_VERSION: prev.version || "previous",
      APP_BUILT: prev.built || "",
      WEB_DIR: join(PREVIOUS, "public"),
    });
  }
  if (!second.ok) {
    current = null;
    const final = { ...problem, fallback: false, previousFailed: existsSync(join(PREVIOUS, "dist", "index.js")) };
    writeProblem(final);
    rescue(final);
  }
}
