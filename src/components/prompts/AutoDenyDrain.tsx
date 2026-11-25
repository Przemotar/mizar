// B183 (11): the countdown light of Claude Code's own permission prompt (the PTY card).
//
// CC draws "will automatically deny this request in 1:58" and redraws it every second. The card's
// bottom edge carries a neutral light that drains to nothing at that deadline: one linear scaleX
// transition, set once. The deadline and the countdown's length are fixed the first time a request
// is seen (by `requestKey`), so a card mounted again - a pane moved or popped out - picks up where
// the time is instead of starting over. No JS runs after the transition starts; Motion Off draws no
// light (CC's words stay).

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { motionEnabled } from "@/lib/motion";

/** "1:58" -> 118 s; null when the line names no time. */
export function autoDenySeconds(text: string | null | undefined): number | null {
  const m = /(\d+):(\d{2})\b/.exec(text ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

const seen = new Map<string, { deadline: number; total: number }>();

/** The deadline and length of a request's countdown, fixed when first seen. */
export function countdownFor(requestKey: string, secondsLeft: number, now: number): { deadline: number; total: number } {
  const known = seen.get(requestKey);
  // CC's own clock is the truth: a remembered deadline it disagrees with (by more than a redraw or
  // two) belongs to an earlier request that asked the same thing.
  if (known && known.deadline > now && Math.abs((known.deadline - now) / 1000 - secondsLeft) <= 3) return known;
  for (const [k, v] of seen) if (v.deadline <= now) seen.delete(k);
  const fresh = { deadline: now + secondsLeft * 1000, total: secondsLeft * 1000 };
  seen.set(requestKey, fresh);
  return fresh;
}

/** 118 -> "1:58". */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * B585 (23) (DESIGN: `PERMISSION · <tool>` … `auto-deny mm:ss`): the countdown as a ticking clock on
 * the right of the card's head, on the same deadline as the drain (fixed when the request is first
 * seen). Claude Code's own sentence is its tooltip. Null when the line names no time.
 */
export function AutoDenyClock({ text, requestKey }: { text: string | null | undefined; requestKey: string }) {
  const seconds = autoDenySeconds(text);
  const [clock] = useState(() => (seconds === null ? null : countdownFor(requestKey, seconds, Date.now())));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!clock) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [clock]);
  if (!clock) return null;
  return (
    <span className="lc-auq-head-count" data-testid="pty-auq-autodeny" title={text ?? undefined}>
      {`auto-deny ${clockText((clock.deadline - now) / 1000)}`}
    </span>
  );
}

export function AutoDenyDrain({ text, requestKey }: { text: string | null | undefined; requestKey: string }) {
  const [on] = useState(() => motionEnabled());
  const seconds = autoDenySeconds(text);
  const [clock] = useState(() => (seconds === null ? null : countdownFor(requestKey, seconds, Date.now())));
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !clock) return;
    const left = Math.max(0, clock.deadline - Date.now());
    el.style.transform = `scaleX(${clock.total > 0 ? Math.min(1, left / clock.total) : 0})`;
    void el.getBoundingClientRect(); // commit the start before the transition is set
    el.style.transition = `transform ${left}ms linear`;
    el.style.transform = "scaleX(0)";
  }, [clock]);
  if (!on || !clock) return null;
  return <span ref={ref} className="lc-perm-drain" data-testid="permission-drain" aria-hidden />;
}
