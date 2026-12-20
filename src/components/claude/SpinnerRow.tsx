// T328 Phase 14 (session 117): spinner row for in-progress assistant turns.
// The Claude TUI shows: "✻ Garnishing… (5s · ↑234 ↓89 · esc to interrupt)"
// The verb rotates every ~3-5s, the elapsed time ticks every second, tokens come from usage events.
// T603 (session 249): Claude Code parity — phase-aware (working=amber / thinking=gold,
// theme-aware via --accent / --accent-hover) + verb gloss shimmer + asterisk pulse.

import { ChevronDown, ChevronRight } from "lucide-react";
import { Shimmer } from "../ui/Shimmer";
import { useState, useRef, useEffect, type KeyboardEvent } from "react";
import { pickSpinnerVerb } from "@/lib/spinner-verbs";
import { useAppHidden } from "@/lib/app-hidden";
import { useSharedNow } from "@/lib/shared-clock";
import { TEARDROP_ASTERISK } from "@/lib/claude-figures";
import { ccDetailOrder, type PtyCompactProgress } from "@/lib/pty-activity";
import { formatTokensCompact } from "@/lib/statusline-bridge";

interface Props {
  startedAt: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Effort level from the session overrides (auto/low/medium/high/xhigh/max).
      Shown as "thinking with X effort" during the thinking phase. */
  effort?: string;
  /** T603: "thinking" → gold verb + "thinking with X effort"; "working" → amber
      verb + "esc to interrupt". Driven by the stream phase (thinking_delta vs
      text_delta) in StreamView. */
  phase?: "thinking" | "working";
  /** T611: live status parsed from claude's TUI (off-`-p` PTY panes), e.g.
      "44s · ↓ 2.3k tokens · thinking with xhigh effort". When set, replaces the
      synthetic "(elapsed · esc to interrupt)" detail with the real activity. */
  liveActivity?: string;
  /** T617 Phase 2: claude's REAL spinner verb parsed from the PTY buffer (e.g. "Hatching").
      When set, replaces the random rotating verb so the GUI matches the terminal exactly. */
  liveVerb?: string;
  /** s804: claude's live ACTIVITY summary — "Thinking for 8s, reading 2 files, running 2 shell
      commands". The `liveActivity` detail above is only time and tokens; this is the WORK. */
  liveWork?: string;
  /** s804: the line under that summary — the command currently running, or the live thinking
      text. Truncated for the row; the raw terminal always has it in full. */
  liveWorkDetail?: string;
  /** B470: the detail's other rows, shown when it is opened. */
  liveWorkDetailRest?: string | null;
  /** B463 / B466: `liveWork` is Claude Code's sentence, not its counter. */
  liveWorkSentence?: boolean;
  /** s839 obs 15: Claude Code's own progress row for a long in-place operation (`/compact`). When
      it is on screen it REPLACES the spinner — CC is not running a turn, it is running that. */
  compact?: PtyCompactProgress | null;
  /** T1884: the running tool's description, on its OWN line under the verb (it used to share the
      verb's slot with Claude Code's spinner text and the two replaced each other: the blink). */
  liveAction?: string;
  /** T1884: Claude Code's bracketed state tags (`STREAMING`) - never in the row, named in its tooltip. */
  liveTags?: string[];
  /** B56: Claude Code's retry row after a failed API call ("API error · Retrying in 0s · attempt
      2/7"), on its own line under the verb - the turn is alive, the API is not answering. */
  liveRetry?: string;
  /** B853: his message is written and Claude Code has shown nothing of it yet - a quiet "Sending…"
      with no verb, no clock and no "esc to interrupt" (nothing runs yet that Esc could stop). */
  sending?: boolean;
  /** B853: he asked to stop that send; the stop goes at Claude Code's first sign. */
  stopRequested?: boolean;
}

/**
 * B470 (the maintainer's pick 2026-11-07, "a preview on click"): the line under the live row stays one line, so the
 * pane does not move on its own; a click shows all of it, a click closes it. It opens only when there is
 * more to see: other rows, or a line the pane cut (read on hover, so a streaming row measures nothing).
 * A new sentence closes it (the key at its call).
 */
function LiveWorkDetail({ detail, rest }: { detail: string; rest?: string | null }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const canOpen = open || !!rest || cut;
  const whole = rest ? `${detail}\n${rest}` : detail;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div
      data-testid="live-work-detail"
      {...(canOpen
        ? {
            role: "button",
            tabIndex: 0,
            "aria-expanded": open,
            onClick: () => {
              if (!window.getSelection()?.toString()) setOpen((o) => !o); // a selection: he is copying from it
            },
            onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              setOpen((o) => !o);
            },
          }
        : {})}
      title={open ? undefined : whole}
      style={{ display: "flex", alignItems: "flex-start", gap: 4, marginTop: 2, fontFamily: "var(--font-mono)", fontSize: 11, cursor: canOpen ? "pointer" : undefined }}
    >
      {/* B544 (the maintainer's pick A, 2026-11-19): Claude Code's own corner before the line, so it reads as a
          sub-step of the row above (CSS, so a copy of the line carries no glyph) */}
      <span className="lc-live-detail-corner" aria-hidden />
      <div
        onPointerEnter={(e) => setCut(e.currentTarget.scrollWidth > e.currentTarget.clientWidth)}
        style={
          open
            ? { flex: 1, minWidth: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 180, overflowY: "auto" }
            : { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }
        }
      >
        {open ? whole : detail}
      </div>
      {canOpen && <Chevron size={12} aria-hidden style={{ flexShrink: 0, marginTop: 1 }} />}
    </div>
  );
}

/** B499: the marker column (the spinner's asterisk, the live row's dot), as Claude Code's gutter. */
const MARK_COL_PX = 18;
/** the random verb's turn, in seconds of the pane's elapsed time (Claude Code rotates its own every ~4 s) */
const VERB_SECS = 4;

export function SpinnerRow({ startedAt, inputTokens, outputTokens, effort, phase = "working", liveActivity, liveVerb, liveWork, liveWorkDetail, liveWorkDetailRest, liveWorkSentence, compact, liveAction, liveTags, liveRetry, sending, stopRequested }: Props) {
  // B443: the clock and the verb rest while nobody can see them; back, the clock reads the time at once.
  // B449: the seconds come from the shared clock (lib/shared-clock) that the pane header and the
  // sidebar rows read, so every working pane's time texts change in ONE React commit, one main frame -
  // four rows on their own 1 s intervals were four frames a second, and every main frame re-samples
  // every running working loop on the main thread.
  const appHidden = useAppHidden();
  const now = useSharedNow(!appHidden);

  // R54: a startedAt a moment ahead of this clock (another clock stamped it) must not read "-1s".
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  // B450: the verb rotates every 4 s as before, but on the shared clock's tick (the 4 s mark of the
  // pane's own elapsed time), not on an interval of its own: four working panes' verb changes were
  // four more React commits and main frames a second on top of the clock's one, and with the working
  // loops running every main frame re-samples all 16 of them on the main thread (~3.7 ms a frame).
  // Now the verb change lands in the same commit as the seconds label.
  const verbTurn = Math.floor(elapsed / VERB_SECS);
  const verbRef = useRef<{ turn: number; verb: string }>({ turn: verbTurn, verb: pickSpinnerVerb() });
  if (verbRef.current.turn !== verbTurn) verbRef.current = { turn: verbTurn, verb: pickSpinnerVerb() };
  const verb = verbRef.current.verb;
  const isThinking = phase === "thinking";
  // s839 obs 15 — CC's own progress row for `/compact`. It replaces the spinner entirely: a
  // rotating verb next to a real progress bar would be two instruments claiming the same fact, and
  // the rotating one is the invented half. No pulse, no shimmer — a bar that is moving already
  // says the session is alive (house style: no decorative motion once a real bar is moving).
  // B801: before the early return below - a hook runs on every render
  const { innerRef, minHeight, heldAt } = useHeldHeight();
  if (compact) return <CompactProgressRow progress={compact} />;
  // B853: nothing of Claude Code's yet - no invented verb or clock; its first sign brings the row.
  if (sending && !liveVerb && !liveActivity && !liveWork) {
    return (
      <div data-testid="spinner-row" data-sending="true" style={{ margin: "8px 0", fontSize: 13, fontFamily: "var(--font-body)", minHeight }}>
        <div ref={innerRef} data-testid="spinner-row-content">
          <div data-testid="spinner-line" style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, whiteSpace: "nowrap" }}>
            <span aria-hidden style={{ width: MARK_COL_PX, flex: "none" }} />
            <span data-testid="spinner-sending" role="status" style={{ color: "var(--fg-muted)" }}>
              Sending…{stopRequested ? " · stop requested" : ""}
            </span>
          </div>
        </div>
      </div>
    );
  }
  // Theme-aware: working = --accent (amber-600 in default dark), thinking =
  // --accent-hover (amber-500 gold). Both adapt to light / dark.
  const spinColor = isThinking ? "var(--fg-muted)" : "var(--fg-secondary)";
  return (
    <div
      data-testid="spinner-row"
      // B817: a report reads the height the row holds and since when
      data-held-at={heldAt ?? undefined}
      title={liveTags && liveTags.length > 0 ? `Claude Code state: ${liveTags.join(", ")}` : undefined}
      style={{
        margin: "8px 0",
        fontSize: 13,
        color: "var(--fg-secondary)",
        fontFamily: "var(--font-body)",
        minHeight,
      }}
    >
    <div ref={innerRef} data-testid="spinner-row-content">
      {/* T1770 F13 (s846 11:49): CC draws the detail block (thinking + commands) ABOVE its
          spinner line, then the spinner, then the Tip. This block used to render BELOW the
          spinner - order swapped to mirror the terminal exactly.
          s804 (user-reported: "I cannot see the thinking and the live status that the raw
          terminal has"). Claude Code prints WHAT it is doing right under its spinner; the launcher
          read only the token/time parenthetical, so the pane showed a dancing verb while the
          terminal two inches below said "running 2 shell commands" and named the command.
          Rendered verbatim from CC's own screen — this is a mirror, not our summary. */}
      {liveWork && (
        // B499 (report 2026-11-09-0905): Claude Code draws this row with a blinking dot in its
        // marker column, at the transcript's left edge; the dot takes the asterisk's column below
        // and the words line up with the spinner's verb.
        <div style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 4, fontSize: 12, color: "var(--fg-muted)" }}>
          <span data-testid="live-work-dot" className="lc-live-dot" aria-hidden style={{ width: MARK_COL_PX, flex: "none", textAlign: "center", color: liveWorkSentence ? "var(--fg-primary)" : spinColor, fontSize: 11, lineHeight: liveWorkSentence ? "20px" : "18px" }}>
            ●
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            {/* B463: a sentence says what it is doing: it reads like the terminal's bright row, at the spinner's size (B469). The counter stays quiet. */}
            <div data-testid="live-work" style={liveWorkSentence ? { color: "var(--fg-primary)", fontWeight: 510, fontSize: 13 } : undefined}>
              {liveWork}
            </div>
            {liveWorkDetail && <LiveWorkDetail key={liveWorkSentence ? liveWork : "counter"} detail={liveWorkDetail} rest={liveWorkDetailRest} />}
          </div>
        </div>
      )}
    {/* B801 (his "the chat jumps", measured by qa-run C54): one line, whatever its text - Claude Code
        swaps "(3s · ↓ 50 tokens · thought for 2s)" and "(4s · thinking)" several times a second, and
        in a narrow pane the long one wrapped: the row grew a line and lost it, the conversation above
        it jumped with each swap. The parenthesis ends in an ellipsis instead (its whole text is the
        title). */}
    <div data-testid="spinner-line" style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, whiteSpace: "nowrap" }}>
      <span
        className="lc-spinner-asterisk"
        style={{ color: spinColor, fontSize: 16, display: "inline-block", width: MARK_COL_PX, textAlign: "center", flex: "none" }}
      >
        {TEARDROP_ASTERISK}
      </span>
      <Shimmer
        className="lc-spinner-verb"
        style={{ ["--lc-spin-color" as string]: spinColor } as React.CSSProperties}
        highlight="var(--lc-spin-highlight)"
      >
        {liveVerb ?? verb}…
      </Shimmer>
      <span data-testid="spinner-detail" title={liveActivity ? `(${ccDetailOrder(formatStatusSeconds(liveActivity))})` : undefined} style={{ fontSize: 12, color: "var(--fg-muted)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
        {liveActivity ? (
          // T617 M2: liveActivity is now full-FPS (read live from a hidden xterm.js buffer)
          // → show claude's real status verbatim; reformat the leading "Ns" to m/h.
          // B491: in Claude Code's own order (a hook phase first).
          <>({ccDetailOrder(formatStatusSeconds(liveActivity))})</>
        ) : (
          <>
            ({formatDuration(elapsed)}
            {inputTokens !== undefined && inputTokens > 0 && (
              <> · ↑ {formatTokensCompact(inputTokens)}</>
            )}
            {outputTokens !== undefined && outputTokens > 0 && (
              <> ↓ {formatTokensCompact(outputTokens)}</>
            )}
            {isThinking && effort && effort !== "auto" ? (
              <> · thinking with {effort} effort</>
            ) : (
              // B491: a real space (a margin read "0s·" in the pane's text)
              <> · esc to interrupt</>
            )}
            )
          </>
        )}
      </span>
    </div>
      {liveAction && (
        <div
          data-testid="spinner-action"
          title={liveAction}
          style={{
            marginLeft: 26,
            fontSize: 12,
            color: "var(--fg-muted)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {liveAction}
        </div>
      )}
      {liveRetry && (
        <div
          data-testid="spinner-api-retry"
          role="status"
          title="Claude Code's own row: the API call failed and Claude Code is retrying it. Nothing to do unless it runs out of attempts."
          style={{ marginLeft: 26, fontSize: 12, color: "var(--lc-error)", overflowWrap: "anywhere" }}
        >
          {liveRetry}
        </div>
      )}
    </div>
    </div>
  );
}

/** B801: how long the row keeps a height it no longer needs. */
export const HELD_HEIGHT_MS = 1500;

/**
 * B801 (his "the chat jumps up and down every fraction of a second", measured by qa-run C54 on 2.1.334):
 * while a turn runs, the rows under the spinner come and go with Claude Code's screen - the folded tool
 * row and its command for each quick call (0.1-0.7 s), the tool's description line (held 4 s), the
 * thinking note - and the conversation pinned above them moved with every one. The row grows at once
 * and gives height back only after HELD_HEIGHT_MS without growing: a run of quick calls holds still,
 * and when the work settles it shrinks once. The turn's end unmounts the row (nothing is held after).
 */
export function useHeldHeight(holdMs = HELD_HEIGHT_MS): { innerRef: (el: HTMLDivElement | null) => void; minHeight: number | undefined; heldAt: number | null } {
  const [held, setHeld] = useState<number | undefined>(undefined);
  // B817: when the held height was last set (a report says how long the row has held it)
  const [heldAt, setHeldAt] = useState<number | null>(null);
  const heldRef = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h >= heldRef.current) {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        if (h !== heldRef.current) {
          heldRef.current = h;
          setHeld(h);
          setHeldAt(Date.now());
        }
        return;
      }
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        const now = Math.ceil(el.getBoundingClientRect().height);
        heldRef.current = now;
        setHeld(now);
        setHeldAt(Date.now());
      }, holdMs);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [el, holdMs]);
  return { innerRef: setEl, minHeight: held, heldAt };
}

/**
 * s839 obs 15 — CC's `/compact` row, mirrored: its label, its elapsed and its own bar fill.
 *
 * Exported because a compaction is NOT a turn: the pane's spinner is gated on `turnState.inProgress`
 * and `/compact` can run with no turn open at all (CC's transcript trace for it is a single
 * `compact_boundary` at the END). A progress row that only appeared when a turn happened to be in
 * flight would be missing exactly when the operator has nothing else to look at.
 */
export function CompactProgressRow({ progress }: { progress: PtyCompactProgress }) {
  const { label, elapsed, percent, filled, total } = progress;
  // The bar follows CC's OWN cell count where it has one, so the launcher never shows a fill the
  // terminal contradicts; the percentage is the fallback for a row drawn with no cells.
  const ratio = total > 0 ? filled / total : percent / 100;
  return (
    <div
      data-testid="compact-progress-row"
      style={{
        margin: "8px 0",
        fontSize: 13,
        color: "var(--fg-secondary)",
        fontFamily: "var(--font-body)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ color: "var(--fg-muted)", fontSize: 16, display: "inline-block" }}>
          {TEARDROP_ASTERISK}
        </span>
        <span>{label}…</span>
        {elapsed && (
          <span style={{ fontSize: 12, color: "var(--fg-muted)", fontVariantNumeric: "tabular-nums" }}>({elapsed})</span>
        )}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6, marginLeft: 26 }}>
        <div
          data-testid="compact-progress-track"
          style={{
            flex: 1,
            maxWidth: 320,
            height: 4,
            borderRadius: 2,
            background: "var(--border)",
            overflow: "hidden",
          }}
        >
          {/* B183 (20): full width, scaled from the left - the bar moves by transform (180 ms,
              `.lc-compact-fill` in styles.css), like every other bar in the app. */}
          <div
            data-testid="compact-progress-fill"
            className="lc-compact-fill"
            style={{
              width: "100%",
              height: "100%",
              background: "var(--chip-on)",
              transformOrigin: "0 50%",
              transform: `scaleX(${Math.round(ratio * 100) / 100})`,
            }}
          />
        </div>
        <span style={{ fontSize: 12, color: "var(--fg-muted)", fontVariantNumeric: "tabular-nums" }}>{percent}%</span>
      </div>
    </div>
  );
}

// T617: claude's TUI emits raw "Ns" even past a minute (e.g. "166s"). Format to m/h.
function formatDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`;
}

// Reformat the leading "<n>s" of claude's live status line ("166s · ↓ …") into m/h.
function formatStatusSeconds(status: string): string {
  return status.replace(/^(\d+)s\b/, (_m, s: string) => formatDuration(parseInt(s, 10)));
}
