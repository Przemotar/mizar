import { useEffect, useState } from "react";
import { minutesUntilClock, type CcUsageLimit } from "@/lib/cc-usage-limit";

/**
 * T1817 (owner s848 00:44) — the pane's state while Claude Code sits at a usage limit.
 *
 * There is nothing to answer: CC waits and continues by itself at the reset (its banner says so).
 * So this is a calm status row, not a question card: which limit, CC's own reset time with a
 * countdown, what happens next, and - only while CC offers it - the one key that cancels the wait,
 * sent to this session alone.
 */

function limitName(limit: CcUsageLimit): string {
  if (limit.kind === "session") return "Session limit";
  if (limit.kind === "weekly") return "Weekly limit";
  if (limit.kind === "model" && limit.kindName) {
    return `${limit.kindName.charAt(0).toUpperCase()}${limit.kindName.slice(1)} limit`;
  }
  return "Usage limit";
}

function formatMinutes(mins: number): string {
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function usageLimitNoticeText(limit: CcUsageLimit, now: Date): string {
  const name = limitName(limit);
  const mins = minutesUntilClock(limit.resetsAt, now);
  const countdown = mins !== null ? ` (in ${formatMinutes(mins)})` : "";
  switch (limit.phase) {
    case "auto-continue":
      return limit.resetsAt
        ? `${name} reached · resumes automatically at ${limit.resetsAt}${countdown}`
        : `${name} reached · resumes automatically when it resets`;
    case "grace":
      return `${name} reached · Claude Code is finishing up`;
    case "reset-pending":
      return "The usage limit has reset · Claude Code waits for Enter to continue";
    case "reached":
      return limit.resetsAt ? `${name} reached · resets at ${limit.resetsAt}${countdown}` : `${name} reached`;
  }
}

interface Props {
  limit: CcUsageLimit;
  /** Sends Claude Code's own Esc to THIS session (T1811 rule: keys only to the pane they belong to). */
  onCancel: () => void;
  /** Injected in tests; production ticks the countdown every 30 s. */
  now?: Date;
}

export function UsageLimitNotice({ limit, onCancel, now }: Props) {
  const [tick, setTick] = useState(() => new Date());
  useEffect(() => {
    if (now) return;
    const id = window.setInterval(() => setTick(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, [now]);
  return (
    <div className="lc-usage-limit-notice" role="status" data-testid="usage-limit-notice" title={limit.line}>
      <span>{usageLimitNoticeText(limit, now ?? tick)}</span>
      {limit.phase === "auto-continue" && (
        <button
          type="button"
          className="lc-app-bar-btn"
          onClick={onCancel}
          title="Sends Claude Code's own Esc to this session and nothing else; no message is written."
        >
          Cancel the wait
        </button>
      )}
    </div>
  );
}
