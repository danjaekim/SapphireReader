import { useEffect, useState } from "react";
import { pageHref } from "./route";

interface Problem {
  at: string;
  failedBuilt: string;
  error: string;
}

/**
 * Shown when the latest update didn't start and the launcher went back to the previous version:
 * says so, and the error behind it (for Claude to fix). Settings > Software update installs the fix once it's out.
 */
export function StartupProblem() {
  const [problem, setProblem] = useState<Problem | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    fetch("/api/startup-problem")
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { problem: Problem | null } | null) => setProblem(b?.problem ?? null))
      .catch(() => {});
  }, []);
  if (!problem) return null;
  const built = problem.failedBuilt ? new Date(problem.failedBuilt) : null;
  return (
    <div className="startupProblem" role="alert">
      <p>
        The latest update{built && !Number.isNaN(built.getTime()) ? ` (built ${built.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })})` : ""} didn't start, so
        Sapphire went back to the previous version. Once a fix is out, install it from{" "}
        <a href={pageHref("status")}>Settings › Software update</a>.{" "}
        {problem.error && (
          <button type="button" className="linkish" onClick={() => setOpen(!open)}>
            {open ? "Hide error" : "Show error"}
          </button>
        )}
      </p>
      {open && <pre>{problem.error}</pre>}
    </div>
  );
}
