// B433 (the maintainer's pick 2026-11-02, variant 2): the mark a quiet rule leaves on its project row - a bell
// for "Only when it asks", a crossed bell for "Silent", with the minutes left of "Silent for 1
// hour". Nothing for "All". Muted grey, never amber (amber is "needs you", DESIGN 3b).

import { useEffect, useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { quietMark, useQuietRulesStore } from "@/lib/quiet-rules";

export function QuietMark({ projectId }: { projectId: string }) {
  const rule = useQuietRulesStore((s) => s.byProject[projectId]);
  const [now, setNow] = useState(() => Date.now());
  const timed = rule?.mode === "silent" && rule.until !== undefined;
  // A timed silence counts down by the minute (and ends on its own); nothing ticks otherwise.
  useEffect(() => {
    if (!timed) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, [timed, rule?.until]);
  const mark = quietMark(rule, now);
  if (!mark) return null;
  return (
    <span className="lc-quiet-mark" data-testid="project-quiet-mark" data-quiet={rule?.mode} title={mark.title} aria-label={mark.title}>
      {mark.icon === "bell" ? <Bell size={12} aria-hidden /> : <BellOff size={12} aria-hidden />}
      {mark.left}
    </span>
  );
}
