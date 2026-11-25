// T1818 (owner s849) — "wait until they finish": an update or a window close that holds until
// every pane is idle, then goes ahead on its own.
//
// Polled, not subscribed: a pane's `busy` is derived from timestamps AND the clock
// (`derivePaneState`), so a pane can stop being busy with no store write at all. The wait fires
// only after SETTLE_POLLS consecutive idle reads, so the gap between one turn ending and a queued
// message starting the next one is not mistaken for "done".

import { create } from "zustand";
import { liveWorkingPanes, type InterruptKind, type WorkingPane } from "@/lib/update-busy";

export const POLL_MS = 1000;
export const SETTLE_POLLS = 2;

interface PendingWait {
  kind: InterruptKind;
  /** Panes still working at the last poll (what the pending chip shows). */
  remaining: number;
}

interface IdleWaitState {
  pending: PendingWait | null;
  /** Resolves true once every pane has been idle for SETTLE_POLLS polls, false when cancelled
   *  (or replaced by a newer wait). `probe` is injectable for tests; production reads the stores. */
  waitForIdle: (kind: InterruptKind, probe?: () => WorkingPane[]) => Promise<boolean>;
  cancel: () => void;
}

let timer: ReturnType<typeof setInterval> | null = null;
let settleCurrent: ((idle: boolean) => void) | null = null;

function stop(result: boolean) {
  if (timer) clearInterval(timer);
  timer = null;
  const settle = settleCurrent;
  settleCurrent = null;
  settle?.(result);
}

export const useIdleWaitStore = create<IdleWaitState>((set) => ({
  pending: null,
  waitForIdle: (kind, probe = () => liveWorkingPanes()) => {
    stop(false);
    set({ pending: { kind, remaining: probe().length } });
    return new Promise<boolean>((resolve) => {
      settleCurrent = resolve;
      let idleStreak = 0;
      timer = setInterval(() => {
        const remaining = probe().length;
        idleStreak = remaining === 0 ? idleStreak + 1 : 0;
        if (idleStreak >= SETTLE_POLLS) {
          set({ pending: null });
          stop(true);
        } else {
          set({ pending: { kind, remaining } });
        }
      }, POLL_MS);
    });
  },
  cancel: () => {
    set({ pending: null });
    stop(false);
  },
}));
