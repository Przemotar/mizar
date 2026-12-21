// T1368 F5 (s668, user-ratified): closing a tab is the app's most common DESTRUCTIVE action —
// it kills the live claude process and drops any queued prompts — yet it had no confirmation
// on any USER entry point (✕, Ctrl+W, palette), while lower-stakes actions (delete note,
// remove worktree) did. This guard asks ONLY when something would actually be lost:
// the session is mid-turn (busy) or the queue is non-empty. An idle pane closes silently.
//
// IMPORTANT: only USER-facing entry points call this; programmatic closes (model-restart,
// resume-replace, manual Restart) go straight to `closeTab` and must never prompt.

import { useTabsStore } from "@/stores/tabsStore";
import { useQueueStore } from "@/stores/queueStore";
import { usePaneActivityStore, writeState, asksDecision } from "@/stores/paneActivityStore";
import { confirmInApp, useConfirmStore } from "@/stores/confirmStore";
import { useUiPrefsStore } from "@/stores/uiPrefsStore";
import { loadHistory } from "@/lib/command-history";
import { readDraft } from "@/lib/draft-store";

export interface CloseGuardVerdict {
  needsConfirm: boolean;
  message: string;
}

const KEPT = " (kept for when you open this session again)";

/** Pure decision — unit-testable without stores/DOM. */
export function closeGuardVerdict(
  tabStatus: "spawning" | "ready" | "ended" | "error",
  paneState: "spawning" | "busy" | "ready" | "idle" | "ended" | "error",
  queueLen: number,
  label: string,
  /** s825 F7: a TUI menu (AskUserQuestion / native permission prompt) is on this pane's screen.
   *  Such a pane is NOT `busy` (the turn paused on the question), so closing it used to ask
   *  nothing while a permission prompt was open — the ✕ just killed the child. */
  menuOpen = false,
  /** s825-fix2 C7: unsent text in this pane's composer. The sweep closed a session holding
   *  `STASH-s825-draft-persist`; nothing asked, and the draft was gone. */
  draftLen = 0,
  /** B870 (3) / B902: the session can be opened again, and what the box and the queue hold comes back with it. */
  draftKept = false,
): CloseGuardVerdict {
  // App language = English (user ruling s668: "the app has to be in English").
  const parts: string[] = [];
  // s829 (backlog #4, batch-1 observation): a pane closed during `spawning` asked NOTHING. A spawn
  // is the longest thing this app does — a worktree spawn is `git worktree add` plus a copy of a
  // large checkout, then the session launch (s804 gave it a phase label for exactly that reason) —
  // and killing it half-way is how a half-created worktree or an orphan child is left behind. The
  // pane has no queue and no draft yet, so every other branch here is silent on it.
  if (tabStatus === "spawning" || paneState === "spawning") {
    parts.push("the session is still STARTING (a worktree spawn can be mid-copy)");
  }
  if (paneState === "busy") parts.push("the session is WORKING (turn in progress)");
  if (menuOpen) parts.push("a question / permission prompt is waiting for your answer");
  if (draftLen > 0) parts.push(`you have unsent text in the composer${draftKept ? KEPT : ""}`);
  if (queueLen > 0) {
    parts.push(
      queueLen === 1
        ? `1 queued message is waiting${draftKept ? KEPT : ""}`
        : `${queueLen} queued messages are waiting${draftKept ? KEPT : ""}`,
    );
  }
  if (parts.length === 0 || tabStatus === "ended" || tabStatus === "error") {
    // Nothing to lose (or the process is already gone — closing just clears the pane;
    // a dead session's queue can't be sent anyway, but DO warn about it so the user
    // can copy the queued text first).
    if (!draftKept && (queueLen > 0 || draftLen > 0) && (tabStatus === "ended" || tabStatus === "error")) {
      return {
        needsConfirm: true,
        message: `"${label}": ${parts[parts.length - 1]} — closing will discard it. Close anyway?`,
      };
    }
    return { needsConfirm: false, message: "" };
  }
  return {
    needsConfirm: true,
    message: `Close "${label}"? ${parts.join(" and ")} — closing kills the process${
      queueLen > 0 && !draftKept ? " and discards the queue" : ""
    }.`,
  };
}

/**
 * User-entry-point close: confirm when losing work, then close.
 * Returns true when the tab was closed.
 */
export function closeTabWithConfirm(tabId: string): boolean {
  const tabs = useTabsStore.getState();
  const tab = tabs.tabs.find((t) => t.tabId === tabId);
  if (!tab) return false;
  const queueLen = useQueueStore.getState().get(tabId).length;
  const activity = usePaneActivityStore.getState().byTab[tabId];
  // B853: a send Claude Code has not taken yet is closed over as a running turn is
  const now = Date.now();
  const paneState = writeState(tab.status, activity, now);
  // B323: a read-only report (/usage) on screen is no prompt waiting for an answer.
  const menuOpen = asksDecision(usePaneActivityStore.getState(), tabId);
  const verdict = closeGuardVerdict(
    tab.status,
    paneState,
    queueLen,
    tab.sessionTitle ?? tab.label,
    menuOpen,
    readDraft(tabId).trim().length,
    // B902: a session that ended before its first message has no conversation to open again
    Boolean(tab.session) && (tab.status === "ready" || Boolean(tab.overrides?.resume_uuid) || loadHistory(tabId).length > 0),
  );
  // B518 (the maintainer's pick 2026-11-17): a session that can keep running without the pane (Claude Code's
  // background, a session host) is asked about first: Cancel / End session / Keep running in
  // background, with "remember my choice". A pane whose session already ended closes as before.
  if (tab.session?.keepable && tab.status !== "ended" && tab.status !== "error") {
    void closeKeepable(tabId, tab.sessionTitle ?? tab.label, verdict);
    return false;
  }
  return closeEnding(tabId, verdict);
}

/** B518: the words of the pane's close ask (pure: the dialog test reads them). */
export const KEEP_ASK = {
  title: (name: string) => `Close "${name}"?`,
  message:
    "The session can keep running without this pane: your phone or claude agents can open it, and its row in the sidebar brings it back here.",
  end: "End session",
  keep: "Keep running in background",
  remember: "Remember my choice (Settings > New sessions changes it)",
} as const;

async function closeKeepable(tabId: string, name: string, verdict: CloseGuardVerdict): Promise<void> {
  const pref = useUiPrefsStore.getState().paneClose;
  if (pref === "keep") {
    await useTabsStore.getState().closeTab(tabId, { keep: true });
    return;
  }
  if (pref === "end") {
    closeEnding(tabId, verdict);
    return;
  }
  const res = await useConfirmStore.getState().chooseRemember(
    KEEP_ASK.message,
    [
      { value: "end", label: KEEP_ASK.end },
      { value: "keep", label: KEEP_ASK.keep, primary: true },
    ],
    "Cancel",
    { title: KEEP_ASK.title(name), rememberLabel: KEEP_ASK.remember, focusChoice: "keep" },
  );
  if (!res) return;
  if (res.remember) useUiPrefsStore.getState().setPaneClose(res.value === "keep" ? "keep" : "end");
  // "End session" is his explicit answer: no second confirm.
  await useTabsStore.getState().closeTab(tabId, { keep: res.value === "keep" });
}

/** The close that ends the session (as before B518): silent, or the T1368 confirm when work would be lost. */
function closeEnding(tabId: string, verdict: CloseGuardVerdict): boolean {
  const tabs = useTabsStore.getState();
  if (!verdict.needsConfirm) {
    void tabs.closeTab(tabId);
    return true;
  }
  // s691 SCAR (T1408) + s698 #6: `window.confirm` in a Tauri webview shims to the dialog
  // plugin, whose runtime ACL rejected the call in dev ("dialog.confirm not allowed. Command
  // not found") even though the compiled capabilities carry dialog:allow-confirm (capabilities,
  // ACL manifest and window label all verified — plugin-level defect). The confirm is now the
  // app's OWN modal (confirmStore/ConfirmHost): no ACL surface, testable, and the safe default
  // (resolve false) is structural. The close (if confirmed) happens async in then().
  void confirmInApp(verdict.message, { danger: true }).then((ok) => {
    if (ok) void tabs.closeTab(tabId);
  });
  return false;
}
