// B138: keep the status API's snapshot current and answer `mizar://focus/<slot>`.

import { openSessionInPane } from "@/lib/open-session";
import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { focusTargetTab, statusSlots } from "@/lib/status-api";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useTauriEvent } from "./use-tauri-event";

/** "Working" includes the last half second of output, so the snapshot is re-derived on a tick
 *  as well as on every store change; it is sent only when it differs. */
const TICK_MS = 1000;

export function useStatusApi(): void {
  useEffect(() => {
    let last = "";
    const push = () => {
      const { tabs, activeTabId } = useTabsStore.getState();
      const { byTab, menuOpenByTab, reportOnlyByTab } = usePaneActivityStore.getState();
      const slots = statusSlots(
        tabs,
        byTab,
        menuOpenByTab,
        activeTabId,
        Date.now(),
        reportOnlyByTab,
      );
      const json = JSON.stringify(slots);
      if (json === last) return;
      last = json;
      // Outside Tauri (the render gate) there is nobody to tell; the next change tries again anyway.
      invoke("set_status_snapshot", { slots }).catch(() => {});
    };
    push();
    const offTabs = useTabsStore.subscribe(push);
    const offActivity = usePaneActivityStore.subscribe(push);
    const timer = window.setInterval(push, TICK_MS);
    return () => {
      offTabs();
      offActivity();
      window.clearInterval(timer);
    };
  }, []);

  // B623: `mizar --resume <id>` (the command Claude Code's exit hint names in a pane) - that session
  // in a pane; Rust raised the window and read its folder from the transcript.
  useTauriEvent<{ uuid: string; cwd: string | null }>("control-resume", (p) => {
    if (p?.uuid) void openSessionInPane(p.uuid, p.cwd).catch((e) => console.warn("[control-resume] failed", e));
  });

  // Rust already raised the window; show the pane the same way a toast click does (T1850).
  useTauriEvent<string>("status-api-focus", (target) => {
    const store = useTabsStore.getState();
    const tabId = focusTargetTab(store.tabs, String(target));
    if (!tabId) return;
    // B183 (1): lands with the landing light, as a toast click does
    store.landOn(tabId);
    if (store.soloTabId && store.soloTabId !== tabId) store.toggleSolo(tabId);
  });
}
