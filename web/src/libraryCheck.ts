import { useCallback, useEffect, useRef, useState } from "react";
import { libraryCheck, startLibraryCheck, type CheckStatus } from "./api";
import { toastError } from "./toast";
import { refreshUpdatesCount } from "./updatesCount";

/**
 * "Check for new chapters": starts the check on the server and follows how far it is. A check that's already
 * running (the scheduled one, or one started on another device) shows too; pressing the button makes that one hurry.
 */
export function useLibraryCheck(onDone: () => void): { pressed: boolean; label: string | null; start: () => void } {
  const [status, setStatus] = useState<CheckStatus | null>(null);
  const [pressed, setPressed] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;
  const started = useRef(false);
  const timer = useRef(0);
  const gone = useRef(false);

  const follow = useCallback((s: CheckStatus) => {
    if (gone.current) return;
    window.clearTimeout(timer.current);
    if (s.running) {
      setStatus(s);
      let misses = 0;
      const ask = () =>
        libraryCheck().then(follow, () => {
          // A dropped request doesn't stop the check itself, so give it a few tries.
          if (gone.current) return;
          if (++misses < 5) timer.current = window.setTimeout(ask, 2000);
          else stop("Lost contact with Sapphire. The check goes on without this page.");
        });
      timer.current = window.setTimeout(ask, 1000);
      return;
    }
    const own = started.current;
    stop(own && s.failed > 0 ? `Couldn't check ${s.failed} of ${s.total} series. Their sources didn't answer.` : null);
    done.current();
    refreshUpdatesCount();
  }, []);

  function stop(problem: string | null) {
    started.current = false;
    setStatus(null);
    setPressed(false);
    if (problem) toastError(problem);
  }

  useEffect(() => {
    gone.current = false;
    libraryCheck().then((s) => s.running && !started.current && follow(s), () => {});
    return () => {
      gone.current = true;
      window.clearTimeout(timer.current);
    };
  }, [follow]);

  const start = useCallback(() => {
    started.current = true;
    setPressed(true);
    startLibraryCheck().then(follow, () => {
      if (!gone.current) stop("Couldn't check for new chapters. Try again.");
    });
  }, [follow]);

  const label = status ? `Checking ${status.done} of ${status.total}…` : pressed ? "Checking sources…" : null;
  return { pressed, label, start };
}
