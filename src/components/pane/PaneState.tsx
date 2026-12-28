// The one status a pane's header says (B155): the word, how long, and what follows it. What waits for the user, or
// failed, stands in a filled chip; anything else is quiet text (B911).
import type { AttentionState } from "@/lib/attention-state";
import { cacheLine, type PaneSignal } from "@/lib/pane-signal";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function PaneState({ state, signal }: { state: AttentionState; signal?: PaneSignal }) {
  if (!state.word) return null;
  const chip = state.kind === "needs-you" ? "wait" : state.kind === "error" || state.kind === "limit" ? "error" : undefined;
  // a waiting pane's tooltip also says how long the prompt cache still holds
  const title = state.why && signal?.ageMs != null ? `${state.title}\n${cacheLine(signal.ageMs, signal.ttlMs)}` : state.title;
  return (
    <span
      className="lc-attn"
      data-testid="pane-signal"
      data-kind={state.why ? (state.why === "decision" ? "decision" : "waiting") : state.kind}
      data-attn-kind={state.kind}
      data-chip={chip}
      title={title}
    >
      <span className="word">{capital(state.word)}</span>
      {state.clock && <span className="clock"> {state.clock}</span>}
      {state.after && (
        <span className="after" data-short={state.tailShort}>
          <span>{state.after}</span>
        </span>
      )}
      {state.note && <span className="note" data-testid="pane-signal-note"> · {state.note}</span>}
    </span>
  );
}
