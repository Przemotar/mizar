// B654 (3), from StreamView: the pane's wiring to its turn owner (pane-machine.ts, B410 stage 2) -
// the turn's read surface for the event handlers (refs: a useState value would be captured in their
// closures, s117), the registration that lets the machine write this pane's state, and the three
// signals the hidden screen reader sends it (and B854's Claude Code queue).
import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { registerPaneTurn, turnSignal, endedBy, shownStatus, type PaneTurnIo } from "./pane-machine";
import { spinnerArmsTurn, type FullScreenView } from "@/lib/slash-fullscreen";
import { mergeStatusFrame, type PtyStatus } from "@/lib/pty-activity";
import { usePaneActivityStore } from "@/stores/paneActivityStore";

type Io = Omit<PaneTurnIo, "turnInProgressRef" | "turnStartedAtRef">;

export function usePaneTurn(tabId: string, io: Io) {
  const turnInProgressRef = useRef(false);
  const turnStartedAtRef = useRef<number | null>(null);
  const { setTurnState, setSpinnerPhase, setStuckTurn, setPtyActivity, dispatchAuq } = io;
  // Registered before the stream listeners' effect, so the machine applies their first signal here.
  useEffect(
    () => registerPaneTurn(tabId, { turnInProgressRef, turnStartedAtRef, setTurnState, setSpinnerPhase, setStuckTurn, setPtyActivity, dispatchAuq }),
    // the state setters are stable: in effect it re-registers on a new tab or a new dispatcher, as before
    [tabId, setTurnState, setSpinnerPhase, setStuckTurn, setPtyActivity, dispatchAuq],
  );
  return { turnInProgressRef, turnStartedAtRef };
}

/** The screen reader's turn signals for PtyLiveStatus. */
export function screenTurnSignals(
  tabId: string,
  fullScreenViewRef: RefObject<FullScreenView | null>,
  setPtyActivity: Dispatch<SetStateAction<PtyStatus | null>>,
  setStuckTurn: Dispatch<SetStateAction<boolean>>,
) {
  return {
    onStatus: (raw: PtyStatus | null) => {
      // The pane's turn machine filters the row (B252: a finished turn's leftover spinner is no
      // status, B394: unless its clock still moves) and arms or closes the turn from it (s837
      // point 29; B250 B7: not while a full-screen view opens); T1884: two stable slots.
      const step = turnSignal(tabId, { kind: "screenStatus", status: raw, now: Date.now(), armsTurn: spinnerArmsTurn(fullScreenViewRef.current) });
      setPtyActivity((prev) => mergeStatusFrame(prev, shownStatus(step), Date.now()));
    },
    onTurnDoneRow: (doneRow: string | null) => {
      // B317: Claude Code is idle with its done line drawn; the transcript's turn end lands
      // seconds later. The machine ends the turn now (B181: not a compaction's); the `result`
      // adds the done line when it comes, with Claude Code's own duration.
      const compacting = Boolean(usePaneActivityStore.getState().byTab[tabId]?.compacting);
      if (endedBy(turnSignal(tabId, { kind: "screenDoneRow", doneRow, now: Date.now(), compacting }))) setPtyActivity(null);
    },
    onActive: () => {
      // B317: a moving spinner is a running turn, whatever the screen's last turn end said;
      // T617: Claude Code IS working (even with no JSONL events) - the stuck-turn clock resets
      turnSignal(tabId, { kind: "screenLive", now: Date.now() });
      setStuckTurn(false); // React bails out if already false (no re-render churn)
    },
    onCcQueue: (queued: boolean) => {
      // B854: a turn end right after Claude Code's own queue may re-arm the turn it took from it
      turnSignal(tabId, { kind: "ccQueue", queued, now: Date.now() });
    },
  };
}
