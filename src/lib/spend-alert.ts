// B398 Stage 3 (docs/redesign/b398/SPEC.md): the spend rate held above ~3x the usual pace for 5
// minutes fires ONE attention event per episode (the store's `lastAlert`, `lib/spend-rate.ts`
// alertStep). It goes out through the channel every other attention event uses: the policy of
// `lib/attention.ts` (`shouldNotify`: the sound policy, the mute, toasts only while the window is
// unfocused), the attention sound and the desktop toast (`notify_pane_ready`), and the
// `lc-attention` window event the app-driver audit listens to. It is window-wide, like the 5-hour
// quota event: it plays the quota's neutral heads-up sound, and a per-pane mute does not silence it.

import { loadAttentionSettings, shouldNotify, type AttentionSettings, type NotifyVerdict } from "@/lib/attention";
import type { SpendAlert } from "@/stores/spendRateStore";

export const SPEND_TOAST_TITLE = "Spending faster than usual";

function multipleText(m: number): string {
  return `${m >= 10 ? Math.round(m) : m.toFixed(1)}×`;
}

/** Pure: "beta · Opus 5.5 · 6 subagents · 3.4× your usual pace" (unknown parts left out). */
export function spendAlertBody(a: Pick<SpendAlert, "name" | "model" | "subagents" | "multiple">): string {
  const n = a.subagents ?? 0;
  return [
    a.name || null,
    a.model || null,
    n > 0 ? `${n} subagent${n === 1 ? "" : "s"}` : null,
    `${multipleText(a.multiple)} your usual pace`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export interface SpendAlertDeps {
  settings?: () => AttentionSettings;
  windowFocused: () => boolean;
  playSound: () => void;
  notify: (title: string, body: string, tabId: string | null) => void;
  dispatch?: (detail: Record<string, unknown>) => void;
  now?: () => number;
}

let lastDesktopTs = 0;

/** Says the alert once. Returns what the policy let through (for the tests and the audit). */
export function deliverSpendAlert(alert: SpendAlert, tabId: string | null, deps: SpendAlertDeps): NotifyVerdict {
  const now = (deps.now ?? Date.now)();
  const windowFocused = deps.windowFocused();
  const verdict = shouldNotify({
    event: "quota",
    settings: (deps.settings ?? loadAttentionSettings)(),
    windowFocused,
    paneActive: true,
    paneMuted: false,
    lastDesktopTs,
    now,
  });
  const body = spendAlertBody(alert);
  deps.dispatch?.({ tabId, event: "spend", body, ...verdict, windowFocused, paneActive: true });
  if (verdict.sound) deps.playSound();
  if (verdict.desktop) {
    lastDesktopTs = now;
    deps.notify(SPEND_TOAST_TITLE, body, tabId);
  }
  return verdict;
}

/** The main window's label (`lib/ui-driver.ts` MAIN_WINDOW_LABEL): the only window that says it. */
export const SPEND_ALERT_WINDOW = "main";

/**
 * The alert for ONE window: only the main window says it - a detached pane window shares the spend
 * (each window has its own store fed by the same readings) and would say it again. `windowLabel`
 * rejecting (outside Tauri: tests, the gate) counts as the main window.
 */
export async function handOffSpendAlert(
  alert: SpendAlert,
  tabId: string | null,
  deps: SpendAlertDeps & { windowLabel: () => Promise<string> },
): Promise<NotifyVerdict | null> {
  const label = await deps.windowLabel().catch(() => SPEND_ALERT_WINDOW);
  if (label !== SPEND_ALERT_WINDOW) return null;
  return deliverSpendAlert(alert, tabId, deps);
}

/** Test seam: forget the last toast's time. */
export function resetSpendAlertThrottle(): void {
  lastDesktopTs = 0;
}
