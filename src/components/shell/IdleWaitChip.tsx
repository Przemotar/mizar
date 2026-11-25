// T1818 - the visible pending state of "Wait until they finish". It lived in the top bar's centre;
// B155 (no top bar) shows it in the sidebar footer, or next to the toggle while the sidebar is hidden.

import { useIdleWaitStore } from "@/stores/idleWaitStore";

/**
 * T1818 — the visible pending state of "Wait until they finish": an update or a window close is
 * holding until every pane is idle. Neutral, not amber (amber is the "waiting for YOU" signal);
 * Cancel drops the wait and nothing happens.
 */
export function IdleWaitChip() {
  const pending = useIdleWaitStore((s) => s.pending);
  const cancel = useIdleWaitStore((s) => s.cancel);
  if (!pending) return null;
  const what = pending.kind === "update" ? "Update" : pending.kind === "restart" ? "Restart" : "Close";
  const n = pending.remaining;
  return (
    <span className="lc-idle-wait-chip" data-testid="idle-wait-chip" role="status">
      {what} waits for {n === 0 ? "the last session to settle" : `${n} working session${n === 1 ? "" : "s"}`}
      <button type="button" onClick={cancel} title={`Cancel the pending ${what.toLowerCase()}`}>
        Cancel
      </button>
    </span>
  );
}
