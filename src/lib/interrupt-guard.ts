// T1818 (owner s849) — the one question an Update and a window close ask before they end the
// sessions this launcher hosts (on the direct PTY host every `claude` is the launcher's child).
//
// Zero working panes -> "none" without a dialog: the common path keeps its one click.

import { chooseInApp } from "@/stores/confirmStore";
import { liveWorkingPanes, interruptPrompt, type InterruptKind, type WorkingPane } from "@/lib/update-busy";

/** `none` = nothing is working, no dialog was shown (today's behaviour); `interrupt` = go ahead
 *  now; `wait` = hold on `idleWaitStore.waitForIdle` first; `cancel` = do nothing. */
export type InterruptChoice = "none" | "interrupt" | "wait" | "cancel";

export async function askBeforeInterrupting(
  kind: InterruptKind,
  panes: WorkingPane[] = liveWorkingPanes(),
): Promise<InterruptChoice> {
  const message = interruptPrompt(kind, panes);
  if (!message) return "none";
  const choice = await chooseInApp(
    message,
    [
      {
        value: "interrupt",
        label: kind === "update" ? "Interrupt and update" : kind === "restart" ? "Interrupt and restart" : "Interrupt and close",
      },
      { value: "wait", label: "Wait until they finish", primary: true },
    ],
    "Cancel",
  );
  return choice === "interrupt" || choice === "wait" ? choice : "cancel";
}
