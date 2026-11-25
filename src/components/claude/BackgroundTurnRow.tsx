// T1830 (owner s849): one compact row for a turn a background notification started (a worker
// finished, a heartbeat fired). Collapsed by default so the reply to HIS last message is not pushed
// off screen; click opens the whole turn in place, and the row stays so it can be closed again.
// B23: collapsed means the WORK only - the turn's closing reply renders below the row regardless.
// Sibling of FoldRow (same left rule, same type size).

import type { BackgroundTurn } from "@/lib/background-turns";
import { FoldCaret } from "@/components/ui/icons";
import { formatStamp } from "@/lib/turn-duration";

// B493 (19): the conversation's one stamp format (a clock time; the day when not today).
function clock(ts: number): string {
  return formatStamp(ts) ?? "";
}

export function BackgroundTurnRow({
  turn,
  expanded,
  onToggle,
}: {
  turn: BackgroundTurn;
  expanded: boolean;
  onToggle: () => void;
}) {
  const time = clock(turn.timestamp);
  return (
    <button
      type="button"
      className="lc-fold-row lc-bg-turn-row"
      data-testid="background-turn-row"
      onClick={onToggle}
      aria-expanded={expanded}
      title={[
        expanded ? "Collapse this background update" : "Show what the session did after this notification",
        // B492: every Monitor event the row stands for, each one's own text.
        ...(turn.monitorEvents ?? []).filter(Boolean).map((e) => e.split("\n")[0]!),
      ].join("\n")}
    >
      <span className="lc-fold-chevron" aria-hidden>
        <FoldCaret open={expanded} />
      </span>
      <span className="lc-bg-turn-kind">Background update</span>
      {/* B493 (16): one line; a longer summary (a multi-line command) opens with the row, in full. */}
      {turn.summary && (
        <span
          className={`lc-fold-label${expanded && turn.fullSummary ? " lc-bg-turn-full" : ""}`}
          title={turn.fullSummary ?? undefined}
        >
          {expanded && turn.fullSummary ? turn.fullSummary : turn.summary}
        </span>
      )}
      {/* B23: the closed row says what it hides; its closing reply renders below it anyway. */}
      {!expanded && turn.hiddenTools > 0 && (
        <span className="lc-bg-turn-hidden" data-testid="background-turn-hidden">
          {turn.hiddenTools === 1 ? "1 tool hidden" : `${turn.hiddenTools} tools hidden`}
        </span>
      )}
      {time && <span className="lc-bg-turn-time">{time}</span>}
    </button>
  );
}

