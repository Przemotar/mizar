// What the main window hears about sessions from outside the pane (B83: moved out of App.tsx,
// each block unchanged in what it does; the four backend subscriptions share `useTauriEvent`).

import { useEffect } from "react";
import { listActiveSessions, listenObservabilityEvents, captureDefaultPrompt } from "@/lib/tauri";
import { quietForAnHour } from "@/lib/quiet-rules";
import { toastActivationTarget } from "@/lib/toast-fold";
import { useTabsStore } from "@/stores/tabsStore";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { useTauriEvent } from "./use-tauri-event";

interface LiveSession {
  session_id: string;
  agent_id: string;
  working_dir: string;
  spawned_at: string;
  /** B492: the process start the main window has (no cutoff when absent). */
  process_started_at?: string | null;
  /** B433: the header's "remote" mark survives the adoption. */
  remote_control?: boolean;
}

function adopt(s: LiveSession): void {
  useTabsStore.getState().adoptSession(
    { session_id: s.session_id, agent_id: s.agent_id, working_dir: s.working_dir, spawned_at: s.spawned_at, process_started_at: s.process_started_at ?? null, remote_control: s.remote_control === true },
    s.agent_id,
  );
}

export function useSessionBridges(): void {
  // T1419 #33 (s701): echo a message that was injected from OUTSIDE the pane (an orchestrator seed,
  // an external steer). The pane echoes what the user TYPES; it never saw these, so the agent appeared
  // to answer a question that exists nowhere on screen. Re-dispatch as the same window event the
  // local send path uses, so there is exactly ONE way a user message reaches the view.
  useTauriEvent<{ session_id: string; text: string }>("claude:external-user-msg", ({ session_id: sessionId, text }) => {
    if (!sessionId || !text) return;
    window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId, text } }));
  });

  // T1850: a click on a desktop toast (Windows) raised this window in Rust and names the pane the
  // toast was about. Bring it up: un-minimize it, make it active, and move a solo view onto it.
  useTauriEvent<{ tabId?: string | null } | null>("lc-toast-activated", (payload) => {
    const store = useTabsStore.getState();
    const target = toastActivationTarget(store.tabs.map((t) => t.tabId), payload?.tabId);
    if (!target) return;
    // B183 (1): a notification jump lands with the landing light (a minimized pane is restored)
    store.landOn(target);
    if (store.soloTabId && store.soloTabId !== target) store.toggleSolo(target);
  });

  // B455: the toast's "Quiet <project> for 1 h" button. The window stays where it is.
  useTauriEvent<{ projectId?: string | null } | null>("lc-toast-quiet", (payload) => {
    if (payload?.projectId) quietForAnHour(payload.projectId);
  });

  // T1371 dock-to-grid: a detached window asks the MAIN window to adopt its live session
  // as a grid tab (separate webviews = separate stores → cross-window Tauri event).
  useTauriEvent<LiveSession>("lc-dock-session", adopt);

  // s702 — ORPHAN RESCUE: on mount, adopt any live session the grid does not already show.
  //
  // Found while driving the app: after a webview reload the backend still had two sessions running
  // and the grid showed NOTHING. The claude processes were alive, doing work, with no way back to
  // them — you would have to kill them from Task Manager and start over. The registry is the
  // authority on what is running; the UI is a view of it, and a view that silently drops half its
  // subject is worse than an empty one, because the sessions are still burning context.
  //
  // (The reload that exposed it was my own tool's, but a WebView2 crash-restart does the same thing
  // — and this is the operator's daily surface.)
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const live = await listActiveSessions();
        if (cancelled || live.length === 0) return;
        const known = new Set(useTabsStore.getState().tabs.map((t) => t.session?.session_id).filter(Boolean));
        for (const s of live) {
          if (known.has(s.session_id)) continue;
          console.info("[App] adopting orphaned live session:", s.session_id, s.agent_id);
          adopt(s);
        }
      } catch (err) {
        // Never block the app's boot on a rescue attempt.
        console.warn("[App] orphan-session rescue failed:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // T501 Track C / T542 session 213: observability event listener (skills + files trace).
  // The reader loop emits "claude:observability-event" per Skill/Read tool_use in stream-json.
  // The frontend listens + appends to the Zustand store; the Context panel reads it (B72: the Trace
  // panel that first showed it is gone). Through the `lib/tauri` wrapper, which tests mock.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false; // s668 L4: KNOWN_ISSUES class #1 guard
    const appendEvent = useObservabilityStore.getState().appendEvent;
    listenObservabilityEvents((event) => {
      appendEvent(event);
      // B22: a session on Claude Code's default prompt (no prompt file) - keep its snapshot as
      // that version's default. The backend saves once per version and ignores the rest.
      if (event.kind === "context_load" && event.label === "prompt_snapshot" && event.record_uuid) {
        const tab = useTabsStore.getState().tabs.find((t) => t.session?.session_id === event.session_id);
        if (tab?.session?.working_dir && !tab.overrides?.system_prompt_file) {
          void captureDefaultPrompt(tab.session.working_dir, event.session_id, event.record_uuid).catch(() => {});
        }
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);
}
