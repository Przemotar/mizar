// B459 / B462: Take over, and on an armed session Now and Cancel; one set of buttons for a sidebar row
// and a watching pane.

import type { MachineSession } from "@/lib/tauri";
import { cancelTakeOver, takeOver, takeOverNow, useTakeover } from "@/lib/take-over";
import { PRODUCT } from "@/lib/product";

export function TakeOverActions({ session: m, hasProject }: { session: MachineSession; hasProject: boolean }) {
  const armed = useTakeover((s) => s.armed?.session_uuid === m.session_uuid);
  if (armed) {
    return (
      <>
        <button
          type="button"
          className="lc-bg-act"
          data-testid="outside-session-now"
          onClick={(e) => {
            e.stopPropagation();
            takeOverNow(m);
          }}
          title="End this session now and continue it in a pane. The reply in progress is lost, and a command it is running may be left unfinished: ask it to check."
        >
          Now
        </button>
        <button
          type="button"
          className="lc-bg-act"
          data-testid="outside-session-cancel"
          onClick={(e) => {
            e.stopPropagation();
            cancelTakeOver();
          }}
          title="Leave this session where it runs"
        >
          Cancel
        </button>
      </>
    );
  }
  return (
    <button
      type="button"
      className="lc-bg-act"
      data-testid="outside-session-take-over"
      disabled={!hasProject}
      onClick={(e) => {
        e.stopPropagation();
        takeOver(m);
      }}
      title={
        !hasProject
          ? "No project in the sidebar has this folder, so it cannot open in a pane. Add the folder as a project."
          : m.status === "idle"
            ? `Continue this session in a ${PRODUCT} pane. Its process here ends first; the conversation stays.`
            : `Continue this session in a ${PRODUCT} pane as soon as its turn ends. Its process here ends then; the conversation stays.`
      }
    >
      Take over
    </button>
  );
}
