// B406 review: labels that print an age ("page · 3m", a commit's "12m") read Date.now() during render
// and used to be refreshed by PaneShell's 750 ms clock re-rendering everything under it. With the
// panes memoized they need their own clock: a slow one, since a minute-resolution age changes once
// a minute at most.
import { useEffect, useState } from "react";

export const SLOW_NOW_MS = 30_000;

/** Date.now(), refreshed every `everyMs` (default 30 s) while the component is mounted. */
export function useSlowNow(everyMs: number = SLOW_NOW_MS): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(id);
  }, [everyMs]);
  return now;
}
