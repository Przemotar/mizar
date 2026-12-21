// T1819 L2 (s849) — what the window's close button asks, and whether it tells the truth.
//
// MEASURED in H5 on the audit instance: under `pty_host: host` the dialog said "1 live session will
// be killed" and "closing the window interrupts them" while the session in fact kept running in
// its host and was re-attached on the next launch. A guard that cries wolf is a guard the operator
// learns to click through, which is exactly when the direct host's warning stops protecting him.
//
// So the plan is decided from `pty_host_status().detached` (the same resolution the spawn uses):
// sessions that outlive the window get a DETACH message, sessions that die with it keep the
// existing interrupt / kill wording.

import { interruptPrompt, type WorkingPane } from "@/lib/update-busy";
import { PRODUCT } from "@/lib/product";

export type WindowClosePlan =
  /** Nothing live: close without asking. */
  | { kind: "close" }
  /** Sessions die with the window and some are working: the three-way interrupt question. */
  | { kind: "interrupt"; message: string }
  /** A plain confirm (sessions end with the window). */
  | { kind: "confirm"; message: string; confirmLabel: string }
  /** T1872 (owner s851): sessions CAN outlive the window - a plain Quit asks which: end them, or
   *  keep them running in the background. (Update and a crash keep them without asking.) */
  | { kind: "keep-or-end"; message: string; endLabel: string; keepLabel: string };

export function windowClosePlan(
  liveSessions: number,
  working: WorkingPane[],
  sessionsSurvive: boolean,
): WindowClosePlan {
  if (liveSessions === 0) return { kind: "close" };
  const n = `${liveSessions} live session${liveSessions === 1 ? "" : "s"}`;
  if (sessionsSurvive) {
    const busy = working.length > 0 ? " Work in progress continues if they keep running." : "";
    return {
      kind: "keep-or-end",
      message:
        `${n} ${liveSessions === 1 ? "is" : "are"} open. End ${liveSessions === 1 ? "it" : "them"}, or keep ` +
        `${liveSessions === 1 ? "it" : "them"} running in the background after the window closes?${busy} ` +
        `Kept sessions stand in the sidebar, marked "in background", when ${PRODUCT} opens again.`,
      endLabel: `End ${liveSessions} session${liveSessions === 1 ? "" : "s"}`,
      keepLabel: "Keep running in background",
    };
  }
  const interrupt = interruptPrompt("close", working);
  if (interrupt) return { kind: "interrupt", message: interrupt };
  return {
    kind: "confirm",
    message: `${n} will end. Close the window?`,
    confirmLabel: "End and close",
  };
}
