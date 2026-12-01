// T1751 (s832) — the frontend end of the UI driver channel.
//
// Gate 2 of 2: this listener attaches ONLY when the Rust side says the process was started with
// `--audit-driver` (or LC_AUDIT_DRIVER=1). In a normal launch the component mounts, asks once, gets
// `false`, and nothing else in the app can be driven from outside.
//
// It renders nothing and owns no logic: `runUiDriverCommand` does the work and is unit-tested.

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { syncStop } from "@/lib/ipc/events";
import {
  runUiDriverCommand,
  shouldHandleDriverCommand,
  MAIN_WINDOW_LABEL,
  type UiDriverVerb,
} from "@/lib/ui-driver";

interface DriverEvent {
  request_id: string;
  verb: UiDriverVerb;
  payload: Record<string, unknown>;
}

export function UiDriverBridge() {
  useEffect(() => {
    let unmounted = false;
    const off = () => {};
    // O0101: the stop drops a listener that attaches after the unmount
    const stop = syncStop((async () => {
      let enabled = false;
      try {
        enabled = await invoke<boolean>("ui_driver_enabled");
      } catch {
        // Not Tauri (a browser-served shot driver) -- there is no channel to attach to.
        return off;
      }
      if (!enabled || unmounted) return off;
      // A marker for the probe: "the bridge is live", distinct from "the flag is set".
      (window as unknown as { __LC_UI_DRIVER__?: boolean }).__LC_UI_DRIVER__ = true;
      // s839 obs 5: which webview this bridge speaks for. A `listen()` listener is registered on
      // EventTarget::Any, so it hears commands addressed to OTHER windows too — the label decides
      // whether this one may answer.
      let myLabel = MAIN_WINDOW_LABEL;
      try {
        myLabel = await invoke<string>("ui_driver_window_label");
      } catch {
        // No backend answer — behave as the main window, which is the documented default target.
      }
      return listen<DriverEvent>("lc:ui-driver", (event) => {
        const { request_id, verb, payload } = event.payload;
        if (!shouldHandleDriverCommand(payload?.label as string | undefined, myLabel)) return;
        let result;
        try {
          result = runUiDriverCommand({ verb, payload }, document);
        } catch (err) {
          // A throw must still answer: an unanswered command times out as NO_UI_RESPONSE, which
          // would blame the transport for a bug in the handler.
          result = { ok: false, error: `THREW:${err instanceof Error ? err.message : String(err)}` };
        }
        void invoke("ui_driver_result", { requestId: request_id, result });
      });
    })());
    return () => {
      unmounted = true;
      stop();
    };
  }, []);
  return null;
}
