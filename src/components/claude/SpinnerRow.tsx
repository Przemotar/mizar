// The line at the end of the conversation while Claude works: the step it is at, or Claude Code's own words, then the time
// and "esc to interrupt". One line whatever its text, so the conversation above it never moves; a click shows the whole
// command. /compact, which is no turn, has a row of its own.
import { useContext, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Shimmer } from "../ui/Shimmer";
import { actionKind, rowTitle } from "@/lib/conversation-new";
import { pickSpinnerVerb } from "@/lib/spinner-verbs";
import { useAppHidden } from "@/lib/app-hidden";
import { useSharedNow } from "@/lib/shared-clock";
import { TEARDROP_ASTERISK } from "@/lib/claude-figures";
import { ccDetailOrder, type PtyCompactProgress } from "@/lib/pty-activity";
import { formatTokensCompact } from "@/lib/statusline-bridge";
import { PresentStepContext } from "../conversation/present-step";
import { StepWords } from "../conversation/StepWords";

interface Props {
  startedAt: number;
  inputTokens?: number;
  outputTokens?: number;
  /** The effort, said while it thinks. */
  effort?: string;
  phase?: "thinking" | "working";
  /** What Claude Code's screen shows: its parenthesis ("44s · ↓ 2.3k tokens · ..."), its verb, its work line, the command
   *  under that and the rest of it, the running tool's description, its state tags (only in the tooltip). */
  liveActivity?: string;
  liveVerb?: string;
  liveWork?: string;
  liveWorkDetail?: string;
  liveWorkDetailRest?: string | null;
  /** `liveWork` is a sentence of Claude's, not Claude Code's counter. */
  liveWorkSentence?: boolean;
  liveAction?: string;
  liveTags?: string[];
  /** Claude Code's row after a failed API call: the turn is alive, the API does not answer. */
  liveRetry?: string;
  /** Claude Code's progress of a /compact: it replaces the line. */
  compact?: PtyCompactProgress | null;
  /** The message is written and Claude Code has shown nothing of it yet: no verb, no clock, nothing to interrupt. */
  sending?: boolean;
  /** The user asked to stop that send; the stop goes at Claude Code's first sign. */
  stopRequested?: boolean;
}

/** The random verb's turn, in seconds of the elapsed time, as Claude Code turns its own. */
const VERB_SECS = 4;

export function SpinnerRow(p: Props) {
  // the clock rests while nobody can see it, and every working pane's time changes in one commit
  const now = useSharedNow(!useAppHidden());
  // a start stamped by another clock may lie a moment ahead
  const elapsed = Math.max(0, Math.floor((now - p.startedAt) / 1000));
  const turn = Math.floor(elapsed / VERB_SECS);
  const drawn = useRef({ turn, verb: pickSpinnerVerb() });
  if (drawn.current.turn !== turn) drawn.current = { turn, verb: pickSpinnerVerb() };
  const steps = useContext(PresentStepContext);
  // what is open is one step's, or one sentence's: the next one starts closed
  const what = steps[0]?.toolUseId ?? p.liveWork ?? "";
  const [opened, setOpened] = useState<string | null>(null);
  const open = opened === what;

  if (p.compact) return <CompactProgressRow progress={p.compact} />;
  if (p.sending && !p.liveVerb && !p.liveActivity && !p.liveWork) {
    return (
      <div className="lc-status" data-testid="spinner-row" data-sending="true">
        <div className="line" data-testid="spinner-line">
          <span className="mark" aria-hidden />
          <span data-testid="spinner-sending" role="status">Sending…{p.stopRequested ? " · stop requested" : ""}</span>
        </div>
      </div>
    );
  }

  const step = steps[0] && rowTitle(steps[0]);
  const words = step && <StepWords title={step} command={actionKind(steps[0]!) === "command"} />;
  const said = p.liveWorkSentence ? p.liveWork : undefined;
  // Claude Code's counter and the tool's description fill in while no step is known
  const beside = step ? null : (said ? null : p.liveWork) ?? p.liveAction;
  const whole = step?.full.includes("\n") || step && step.full.length > 60 ? step.full : [p.liveWorkDetail, p.liveWorkDetailRest].filter(Boolean).join("\n");
  const Chevron = open ? ChevronDown : ChevronRight;
  const inside = p.liveActivity ? ccDetailOrder(formatStatusSeconds(p.liveActivity)) : null;
  // the clock is always whole; what follows it gives way in a narrow pane
  const clock = inside === null ? formatDuration(elapsed) : inside.split(" · ")[0]!;
  return (
    <div className="lc-status" data-testid="spinner-row" title={p.liveTags?.length ? `Claude Code state: ${p.liveTags.join(", ")}` : undefined}>
      <div className="line" data-testid="spinner-line">
        <span className="mark lc-spinner-asterisk" aria-hidden>{TEARDROP_ASTERISK}</span>
        {said ? (
          <span className="said" data-testid="live-work">{said}</span>
        ) : (
          <Shimmer className={step ? "now" : "lc-spinner-verb"} highlight="var(--lc-spin-highlight)">{words ?? `${p.liveVerb ?? drawn.current.verb}…`}</Shimmer>
        )}
        {said && words && <span className="now" data-testid="spinner-step">{words}</span>}
        {steps.length > 1 && <span className="more" data-testid="spinner-more">and {steps.length - 1} more</span>}
        {beside && <span className="now" data-testid={p.liveWork ? "live-work" : "spinner-action"} title={beside}>{beside}</span>}
        <span className="time" data-testid="spinner-detail" title={inside ? `(${inside})` : undefined}>
          ({clock}<span className="rest">{inside?.slice(clock.length) ?? (
            <>
              {!!p.inputTokens && <> · ↑ {formatTokensCompact(p.inputTokens)}</>}
              {!!p.outputTokens && <> ↓ {formatTokensCompact(p.outputTokens)}</>}
              {p.phase === "thinking" && p.effort && p.effort !== "auto" ? <> · thinking with {p.effort} effort</> : <> · esc to interrupt</>}
            </>
          )}</span>)
        </span>
        {whole && (
          <button type="button" className="ui-ib" data-testid="live-work-toggle" aria-expanded={open} aria-label={open ? "Hide the whole command" : "Show the whole command"} title={open ? undefined : whole} onClick={() => setOpened(open ? null : what)}>
            <Chevron size={13} aria-hidden />
          </button>
        )}
      </div>
      {open && whole && <pre className="whole" data-testid="live-work-detail">{whole}</pre>}
      {p.liveRetry && (
        <div className="retry" data-testid="spinner-api-retry" role="status" title="Claude Code's own row: the API call failed and Claude Code is retrying it. Nothing to do unless it runs out of attempts.">
          {p.liveRetry}
        </div>
      )}
    </div>
  );
}

/** Claude Code's /compact: its label, its time and its own bar, never a fill the terminal contradicts. */
export function CompactProgressRow({ progress }: { progress: PtyCompactProgress }) {
  const { label, elapsed, percent, filled, total } = progress;
  const ratio = total > 0 ? filled / total : percent / 100;
  return (
    <div className="lc-status" data-testid="compact-progress-row">
      <div className="line">
        <span className="mark" aria-hidden>{TEARDROP_ASTERISK}</span>
        <span className="now">{label}…</span>
        <span className="track" data-testid="compact-progress-track"><i className="lc-compact-fill" data-testid="compact-progress-fill" style={{ transform: `scaleX(${Math.round(ratio * 100) / 100})` }} /></span>
        <span className="time">{percent}%{elapsed ? ` · ${elapsed}` : ""}</span>
      </div>
    </div>
  );
}

/** Claude Code prints bare seconds past a minute too ("166s"). */
function formatDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m ${sec % 60}s` : `${m}m ${sec % 60}s`;
}

const formatStatusSeconds = (status: string): string => status.replace(/^(\d+)s\b/, (_m, s: string) => formatDuration(parseInt(s, 10)));
