// s829 (backlog #5) — the usage/limit seat in the pane statusline.
//
// THE PAIN. The owner sat at a 5-hour usage limit and the launcher said nothing; on 2026-09-06 he
// hit it twice with no signal in the app at all. The terminal underneath the pane knew both times.
//
// WHERE THE TRUTH LIVES — measured, not assumed (two independent sources, both already on screen):
//
//  1. THE PERCENTAGE + THE COUNTDOWN come from Claude Code's own statusline, which `cc-statusline.ts`
//     already parses out of the hidden xterm buffer. Verbatim capture from a live 2.1.220 session
//     (`src/lib/__tests__/cc-statusline.test.ts`):
//
//         ctx: ? | 5h: 7% →0:52 | 7d: 48%/57%✓ | msg ? | opus-5 @high
//
//     `fiveHourPct` (7) and `fiveHourReset` ("0:52", time REMAINING) were parsed since s790 and then
//     thrown away: `fiveHourPct` reached the bridge, which coloured a number nothing rendered, and
//     `fiveHourReset` reached nothing at all. Nobody could see either.
//
//  2. THE AUTO-CONTINUE STATE comes from Claude Code's own banner. These are not guesses about what
//     CC "probably prints": they are the literals compiled into `claude` 2.1.269 on this machine
//     (`strings ~/.local/share/claude/versions/2.1.269`), with `·` = U+00B7:
//
//         function cS(l,p){return "Usage limit reached · continuing automatically "+hS(l,p)+" · esc or type to cancel"}
//         function dS(l,p){return "Usage limit reached again after you continued · continuing automatically "+hS(l,p)+" · the automatic-continue setting no longer ends this wait (esc or /rate-limit-options still can)"}
//         function uu(l,p){if(l.phase==="stale")return "Your usage limit has reset · press enter to continue";
//                          if(l.phase!=="armed")return "";
//                          if(p)return "Usage limit reached · continuing shortly · esc to cancel";
//                          let h=Ju(l.resetsAtSeconds);
//                          return h?"Usage limit reached · continuing automatically at "+h+" · esc to cancel"
//                                  :"Usage limit reached · continuing automatically when it resets · esc to cancel"}
//         …plus the grace-window notice: "Usage limit reached · finishing up"
//            and the credits one:         "Usage limit reached · a little extra on us, then your credits"
//
//     `Ju` renders the reset as a WALL CLOCK in the user's locale with a lowercased meridiem
//     (`toLocaleTimeString("en-US",{hour:"numeric",minute:…,hour12:true})` → `8pm` / `8:49pm`), so the
//     value this module reports from a banner is CC's own string, copied, never reformatted.
//
// WHAT THIS MODULE WILL NOT DO. It never invents a percentage. When CC's statusline is absent from a
// pane's terminal (a different statusline command, or none configured) the chip says so and the
// tooltip explains it — an unknown gauge is its own state, exactly as `v-unknown` is for ctx (s790).
// The one DERIVED value is the wall clock, computed from CC's own countdown plus the local clock,
// and it is labelled as derived in the tooltip.

import { stripAnsi } from "./cc-statusline";

/** The limit states Claude Code draws, in the order they can appear. */
export type CcLimitPhase =
  /** `Usage limit reached · continuing automatically at 8:49pm · esc to cancel` — CC is WAITING. */
  | "auto-continue"
  /** `Usage limit reached · finishing up` — the grace window: CC still answers, but is wrapping up. */
  | "grace"
  /** `Your usage limit has reset · press enter to continue` — the wait ended, CC needs a keypress. */
  | "reset-pending"
  /** `Usage limit reached` with none of the above tails — reached, no continuation promised. */
  | "reached";

/** T1817 — WHICH limit, from CC's own "You've hit your <x> limit" row. `null` = CC did not say. */
export type CcLimitKind = "session" | "weekly" | "model";

export interface CcUsageLimit {
  phase: CcLimitPhase;
  kind?: CcLimitKind | null;
  /** The limit's name as CC printed it (`session`, `weekly`, `Opus weekly`), for the model kind. */
  kindName?: string | null;
  /** CC's OWN reset token when its banner carries one (`8:49pm`); null when the banner has none. */
  resetsAt: string | null;
  /** The banner line as it stood on screen, ANSI stripped — the tooltip shows it verbatim. */
  line: string;
}


// ANCHORED at the start of the row (after the TUI's indent and any leading glyph). CC builds
// these notices as whole lines, so a mid-sentence occurrence is prose quoting the banner — the
// launcher's own transcript does exactly that, and a length cap alone cannot tell them apart
// (the second-hit variant is 196 columns of genuine banner).
const REACHED_RE = /^[^A-Za-z0-9]{0,4}\s*Usage limit reached/i;
const RESET_PENDING_RE = /^[^A-Za-z0-9]{0,4}\s*Your usage limit has reset/i;
const GRACE_RE = /·\s*finishing up\b/i;
const CREDITS_RE = /a little extra on us/i;
const CONTINUING_RE = /continuing (automatically|shortly)/i;
/** `continuing automatically at 8:49pm ·` — CC's own clock token, taken whole. */
const RESET_AT_RE = /continuing automatically at\s+([^\s·]+)/i;
/** T1817 — the row CC prints above the banner, measured on the owner's screen (s848 00:44):
 *  `⎿  You've hit your session limit · resets 1:30am (Europe/Warsaw)`. */
const HIT_RE = /You(?:'|’)ve hit your\s+(.+?)\s+limit\b(?:\s*·\s*resets\s+([^(·]+?))?\s*(?:\(|·|$)/i;

function limitKindOf(name: string): CcLimitKind {
  const n = name.toLowerCase();
  // B396: Claude Code 2.1.312 calls the 5-hour window the "5-hour limit" (it was "session limit").
  if (n === "session" || n === "5-hour" || n === "5 hour") return "session";
  if (n === "weekly") return "weekly";
  return "model";
}

/** The newest "You've hit your … limit" row on screen, if any. */
function findHitRow(lines: string[]): { kind: CcLimitKind; name: string; resets: string | null } | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const clean = stripAnsi(lines[i] ?? "").trim();
    if (!clean || clean.length > 240) continue;
    const m = clean.match(HIT_RE);
    if (m) return { kind: limitKindOf(m[1]!), name: m[1]!, resets: m[2]?.trim() || null };
  }
  return null;
}

/**
 * Find Claude Code's usage-limit banner in a screen dump. `null` = no banner on screen, which is the
 * normal case and must never be read as an error.
 *
 * Scans bottom-up: the terminal redraws, so the newest frame is the last matching row.
 */
export function parseUsageLimitBanner(lines: string[]): CcUsageLimit | null {
  const banner = parseBannerRow(lines);
  if (!banner) return null;
  const hit = findHitRow(lines);
  return {
    ...banner,
    kind: hit?.kind ?? null,
    kindName: hit?.name ?? null,
    resetsAt: banner.resetsAt ?? (banner.phase === "reset-pending" ? null : hit?.resets ?? null),
  };
}

/**
 * T1817 — minutes from `now` until CC's own wall-clock token (`1:30am`, `8pm`), the next time that
 * clock comes round. A token that is not a bare time (`Mon 9am`) returns null: no countdown is
 * better than a guessed one.
 */
export function minutesUntilClock(token: string | null, now: Date): number | null {
  const m = (token ?? "").trim().match(/^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)$/i);
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (m[3]!.toLowerCase() === "pm") h += 12;
  const at = new Date(now);
  at.setHours(h, Number(m[2] ?? 0), 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return Math.round((at.getTime() - now.getTime()) / 60_000);
}

function parseBannerRow(lines: string[]): CcUsageLimit | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const clean = stripAnsi(lines[i] ?? "").trim();
    if (!clean) continue;
    // A banner is a status row, never prose about one — the anchors below carry that, and this
    // cap is only the terminal's own width (the PTY is 200 columns; the longest genuine banner,
    // the second-hit variant, is 196).
    if (clean.length > 240) continue;

    if (RESET_PENDING_RE.test(clean)) {
      return { phase: "reset-pending", resetsAt: null, line: clean };
    }
    if (!REACHED_RE.test(clean)) continue;
    if (GRACE_RE.test(clean) || CREDITS_RE.test(clean)) {
      return { phase: "grace", resetsAt: null, line: clean };
    }
    if (CONTINUING_RE.test(clean)) {
      const at = clean.match(RESET_AT_RE);
      return { phase: "auto-continue", resetsAt: at ? at[1]! : null, line: clean };
    }
    return { phase: "reached", resetsAt: null, line: clean };
  }
  return null;
}

/**
 * `"0:52"` (hours:minutes REMAINING, as CC's statusline prints after `→`) + a clock → the wall time
 * the window resets, 24-hour. Returns null for anything that is not that shape, so a drifted
 * statusline yields "unknown" rather than a plausible wrong time.
 */
export function resetClockFromCountdown(countdown: string | null, now: Date): string | null {
  if (!countdown) return null;
  const m = countdown.trim().match(/^(\d{1,2}):([0-5]\d)$/);
  if (!m) return null;
  const mins = Number(m[1]) * 60 + Number(m[2]);
  if (!Number.isFinite(mins)) return null;
  const at = new Date(now.getTime() + mins * 60_000);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

