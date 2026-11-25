// The window's close guard (B83: moved out of App.tsx unchanged).
//
// s811 (user ask): closing the WINDOW kills every live session — the per-tab close guard
// (close-guard.ts) never sees it. Same policy, window-scale: a mid-turn session or a
// non-empty queue gets a LOUD confirm; any live session at all gets a light one; an empty
// launcher closes silently. Confirm = the app's own modal (window.confirm is ACL-broken
// in the Tauri webview — s691 T1408), then destroy() so the guard doesn't re-fire.

import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { chooseInApp, confirmInApp, useConfirmStore } from "@/stores/confirmStore";
import { askBeforeInterrupting } from "@/lib/interrupt-guard";
import { liveWorkingPanes } from "@/lib/update-busy";
import { useIdleWaitStore } from "@/stores/idleWaitStore";
import { useTabsStore } from "@/stores/tabsStore";
import { windowClosePlan } from "@/lib/window-close-prompt";

export function useWindowCloseGuard(): void {
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let closing = false;
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        if (closing) return;
        try {
          const { tabs: liveTabs } = useTabsStore.getState();
          const live = liveTabs.filter(
            (t) => t.session && t.status !== "ended" && t.status !== "error",
          );
          if (live.length === 0) return;
          event.preventDefault();
          // s813 (user-caught: X and taskbar-Close "did nothing"): a close request arriving while
          // a confirm is ALREADY pending is the user INSISTING — force the close instead of
          // silently swallowing the click (confirmStore.ask would resolve false immediately, which
          // is indistinguishable from a cancel). An unclosable window is strictly worse than a
          // skipped confirm.
          if (useConfirmStore.getState().pending) {
            closing = true;
            void getCurrentWindow().destroy();
            return;
          }
          const destroy = () => {
            closing = true;
            void getCurrentWindow().destroy();
          };
          // T1818 (owner s849): a pane with a running turn or a live subagent gets the three-way
          // ask - wait until they finish / interrupt and close / cancel. A second X while the
          // wait is pending re-asks (the wait is replaced, never stacked).
          // T1819 L2: under a host that outlives the window nothing is interrupted, so the
          // question is a detach confirm instead (`windowClosePlan`). Unreadable status = the
          // direct host's wording (the one that cannot under-warn).
          // B518: a pane on Claude Code's background session outlives the window on any host too.
          const sessionsSurvive =
            live.some((t) => t.session?.keepable === true) ||
            (await invoke<{ detached: boolean }>("pty_host_status")
              .then((st) => st.detached)
              .catch(() => false));
          const working = liveWorkingPanes();
          const plan = windowClosePlan(live.length, working, sessionsSurvive);
          if (plan.kind === "close") {
            destroy();
          } else if (plan.kind === "keep-or-end") {
            // T1872: a plain Quit decides the sessions' fate; Update and a crash never reach here.
            const choice = await chooseInApp(
              plan.message,
              [
                { value: "end", label: plan.endLabel },
                { value: "keep", label: plan.keepLabel, primary: true },
              ],
              "Cancel",
            );
            if (choice === "end") {
              await Promise.allSettled(
                live.map((t) => invoke("close_session", { sessionId: t.session!.session_id })),
              );
              destroy();
            } else if (choice === "keep") {
              destroy();
            }
          } else if (plan.kind === "interrupt") {
            const choice = await askBeforeInterrupting("close", working);
            if (choice === "interrupt") destroy();
            else if (choice === "wait" && (await useIdleWaitStore.getState().waitForIdle("close"))) destroy();
          } else if (await confirmInApp(plan.message, { confirmLabel: plan.confirmLabel, danger: true })) {
            destroy();
          }
        } catch (err) {
          // s813: the guard exists to protect sessions, not to trap the operator — on ANY defect
          // inside the guard the close PROCEEDS. (preventDefault may already have fired above, so
          // an exception here would otherwise leave the window unclosable with zero feedback.)
          console.error("close-guard failed — closing anyway", err);
          closing = true;
          void getCurrentWindow().destroy();
        }
      })
      .then((u) => {
        unlisten = u;
      });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);
}
