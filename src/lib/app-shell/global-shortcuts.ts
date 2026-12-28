// The launcher's window-wide keyboard shortcuts. B83: moved out of App.tsx unchanged in what each
// key does, so they can be tested without mounting the shell; the two keydown listeners it had
// (this one and Ctrl+B for the sidebar) are one now, bound once for the life of the window.
//
// Keyboard shortcuts (CCD-17 scheme):
//   Ctrl/Cmd+K       → toggle command palette
//   Ctrl/Cmd+W       → close active tab
//   Ctrl/Cmd+1..9    → switch to pane N
//   Ctrl/Cmd+Shift+T → spawn another session for active tab's agent
//   ?                → toggle shortcuts help (no modifier, ignored if input focused)

import { useEffect, useRef } from "react";
import { anyDialogOpen } from "@/components/ui/Dialog";
import { closeTabWithConfirm } from "@/lib/close-guard";
import { exportConversation, jumpUserMessage } from "@/lib/pane-actions";
import { openReportForCurrentPane } from "@/lib/report-events";
import { toggleSoundsMuted } from "@/lib/attention";
import { useTabsStore } from "@/stores/tabsStore";
import { useInboxStore } from "@/stores/inboxStore";
import { minimizeToDock, restoreFromDock } from "@/lib/dock-flight";
import { usePerfHudStore } from "@/stores/perfHudStore";
import { openProfilerWindow } from "@/lib/profiler-window";
import { useAgentsStore } from "@/stores/agentsStore";
import { isMacPlatform } from "@/lib/platform-keys";

/** B776 (Mac code review 2.12): the app's shortcut modifier. On the Mac it is Cmd alone - Control is
 *  a key of its own there (Control+K deletes to the end of the line in any text field, Control+W
 *  and Control+M are terminal habits), so Control+K no longer opens the palette. Elsewhere Ctrl,
 *  and Cmd / Win as before. */
function appModifier(e: KeyboardEvent): boolean {
  return isMacPlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey || e.metaKey;
}

export interface ShortcutContext {
  /** One of the shell's own overlays is open (palette, help, settings, diagnostics, usage, search,
   *  model / effort picker, inspector). Shell dialogs are checked separately (`anyDialogOpen`). */
  overlayOpen: boolean;
  togglePalette: () => void;
  toggleShortcuts: () => void;
  toggleSettings: () => void;
  toggleSearch: () => void;
  toggleSidebar: () => void;
}

/** The keyboard is in a text field or a terminal. */
export function inTextField(): boolean {
  const el = document.activeElement;
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.isContentEditable)
  );
}

/** B639: a character key (no Ctrl / Cmd / Alt, not mid-composition) while no element has the focus. */
function typedWithFocusNowhere(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.key.length !== 1) return false;
  // B628: a key something already handled is not typing - E on an Inbox row settles it, the row
  // leaves (the focus with it), and the key must not then pull the focus into a composer
  if (e.defaultPrevented) return false;
  const el = document.activeElement;
  return el === null || el === document.body || el === document.documentElement;
}

export function handleGlobalShortcut(e: KeyboardEvent, ctx: ShortcutContext): void {
  // T302a: Cmd+B / Ctrl+B → toggle sidebar collapse. It was a listener of its own, never gated by
  // the overlays, so it is checked before the gate.
  if (appModifier(e) && e.key === "b" && !e.shiftKey && !e.altKey) {
    if (!inTextField()) {
      e.preventDefault();
      ctx.toggleSidebar();
    }
    return;
  }

  // s790 — while an overlay owns the screen, the global shortcuts must not act on what is
  // UNDERNEATH it. Before this gate, reading the shortcut list with Ctrl+W still closed the
  // active tab behind it, Ctrl+1..9 still switched panes, and Ctrl+O still cycled the view
  // mode. None of the seven overlay flags were consulted anywhere in this handler.
  // The two toggles that DISMISS an overlay stay live, or the gate would trap the user in it.
  // R10: every shell dialog and modal overlay (Report a problem, Resume, confirms, project
  // dialogs) - none of them had a flag here, so Ctrl+W closed the pane behind them.
  if (ctx.overlayOpen || anyDialogOpen()) {
    const isPaletteToggle = appModifier(e) && (e.key === "k" || e.key === "K");
    const isHelpToggle = e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!isPaletteToggle && !isHelpToggle) return;
  }

  // `?` with no modifier and no text-entry focus opens the shortcuts
  // overlay. Checking `activeElement` keeps the key usable inside the
  // xterm pane or any textarea (typing `?` stays in input, not help).
  if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (!inTextField()) {
      e.preventDefault();
      ctx.toggleShortcuts();
      return;
    }
  }

  // B639 (report 2026-11-24-1833: "I click another pane and the focus does not move, the composer stays
  // in the old one"): a closed pane takes the focus with it (to the page itself), and a click aimed at
  // a composer while the grid still moves lands in its pane but beside the box - the pane is the active
  // one (its ring, B575), the focus is nowhere and the keys went nowhere. A character typed with the
  // focus nowhere goes to the active pane's composer (the key's own insert follows the focus).
  // B628 (his pick 2026-11-24, Inbox): Ctrl+Z / Cmd+Z while a row action's Undo shows takes the
  // action back - never inside a text field or a terminal (their own undo keeps the key)
  if (appModifier(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && !inTextField()) {
    const inbox = useInboxStore.getState();
    if (inbox.undo || inbox.closes.length > 0) {
      e.preventDefault();
      inbox.runUndo();
      return;
    }
  }

  if (typedWithFocusNowhere(e)) {
    const box = document.querySelector<HTMLTextAreaElement>(".lc-grid > .lc-pane.active textarea.lc-input-text");
    if (box && !box.disabled) box.focus();
    return;
  }

  // B155 (A4, owner 2026-10-13): Ctrl/Cmd+J (jump to the session waiting longest) is gone with the
  // top bar's "Waiting for you" chip - the panes and the sidebar's session rows show who waits.

  // B72 (owner 2026-10-06): Alt+↑ / Alt+↓ scroll the active pane to your previous / next
  // message - the menu rows that did it were noise. A terminal keeps its own keys.
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    const inTerminal = e.target instanceof Element && e.target.closest(".xterm") !== null;
    const s = useTabsStore.getState();
    const sid = s.tabs.find((t) => t.tabId === s.activeTabId)?.session?.session_id;
    if (!inTerminal && sid) {
      e.preventDefault();
      jumpUserMessage(sid, e.key === "ArrowUp" ? "prev" : "next");
      return;
    }
  }

  if (!appModifier(e)) return;
  const state = useTabsStore.getState();
  const active = state.tabs.find((t) => t.tabId === state.activeTabId);

  // s792 SOLO/zoom — the grid's missing half. Measured in the s790 audit: at 1440x900 with six
  // panes each session gets ~330px of transcript and the composer placeholder clips mid-sentence,
  // so the product could not honestly host the six sessions it exists for. Solo is the cheap half
  // of the fix (splitters are the other): read one session full-window WITHOUT closing the rest.
  // Siblings keep running - this is a view change, never a lifecycle one.
  // T1847: Ctrl/Cmd+Alt+R → report a problem in the active pane. `code`, not `key`: with Alt
  // held, macOS turns R into a symbol. Checked before Ctrl+Shift+R (reload agents).
  // R34 (review 2026-09-29): on Windows AltGr arrives as Ctrl+Alt, so AltGr+M (µ on a German
  // layout) toggled the sounds and the character could not be typed. AltGr is not a shortcut.
  const altGr = e.getModifierState?.("AltGraph") === true;
  if (e.altKey && !e.shiftKey && !altGr && e.code === "KeyR") {
    e.preventDefault();
    openReportForCurrentPane();
    return;
  }
  // B691: Ctrl/Cmd+Alt+P → the profiler window (`code`: macOS turns Alt+P into a symbol)
  if (e.altKey && !e.shiftKey && !altGr && e.code === "KeyP") {
    e.preventDefault();
    void openProfilerWindow().catch((err) => console.warn("profiler window:", err));
    return;
  }
  // T1886: Ctrl/Cmd+Alt+M → mute / unmute every sound (the top bar's speaker button). `code`
  // for the same macOS Alt reason as above; checked before the two M bindings below.
  if (e.altKey && !e.shiftKey && !altGr && e.code === "KeyM") {
    e.preventDefault();
    toggleSoundsMuted();
    return;
  }
  // T1828: Ctrl/Cmd+Shift+M → minimize the active pane to the dock. Checked BEFORE the solo
  // binding below, which would otherwise take the shifted M too. Neither Claude Code nor the
  // launcher binds it.
  if (e.shiftKey && (e.key === "m" || e.key === "M")) {
    if (active) {
      e.preventDefault();
      minimizeToDock(active.tabId);
    }
    return;
  }
  if (e.key === "m" || e.key === "M") {
    if (active) {
      e.preventDefault();
      state.toggleSolo(active.tabId);
    }
    return;
  }

  if (e.key === "k" || e.key === "K") {
    e.preventDefault();
    ctx.togglePalette();
    return;
  }

  // Ctrl/Cmd+, → Settings (industry convention, matches VS Code).
  if (e.key === ",") {
    e.preventDefault();
    ctx.toggleSettings();
    return;
  }

  // T350 session 123: Ctrl+Shift+F → cross-pane search (industry convention,
  // matches VS Code "Find in Files"). Mac: Cmd+Shift+F works too.
  if (e.shiftKey && (e.key === "f" || e.key === "F")) {
    e.preventDefault();
    ctx.toggleSearch();
    return;
  }

  if (e.key === "w" || e.key === "W") {
    if (active) {
      e.preventDefault();
      // T1368 F5: Ctrl+W is browser muscle-memory — confirm before killing a
      // busy session / dropping queued prompts.
      closeTabWithConfirm(active.tabId);
    }
    return;
  }

  // Ctrl+Alt+1..6 quick agent switch -- REVERTED in session 185 on the user's explicit
  // "not that one" feedback. The Ctrl+1..9 per-pane switch is kept (proven UX).

  // Session 185 ROUND 3 G10: Ctrl+Shift+R → hot-reload the agents config without
  // restarting the launcher. Sister palette action-reload-agents.
  if (e.shiftKey && (e.key === "r" || e.key === "R")) {
    e.preventDefault();
    void useAgentsStore.getState().refresh().then(() => {
      window.dispatchEvent(new CustomEvent("lc-agents-reloaded"));
      console.info("[agents] reloaded via Ctrl+Shift+R");
    });
    return;
  }

  // s839 obs 14: Ctrl/Cmd+Shift+P → the debug perf HUD. The one measurement surface the
  // operator reaches for WHILE the app is slow, so it gets a key and not only a button.
  if (e.shiftKey && (e.key === "p" || e.key === "P")) {
    e.preventDefault();
    usePerfHudStore.getState().toggle();
    return;
  }

  // Ctrl/Cmd+Shift+E -> the active pane's "Export conversation (.md)", the same export as the pane's
  // ⋯ menu and the palette row (B264 O8: one exporter, the one that writes what the pane shows).
  if (e.shiftKey && (e.key === "e" || e.key === "E")) {
    e.preventDefault();
    if (active?.session) exportConversation(active.session.session_id, "download");
    return;
  }

  if (!e.shiftKey && !e.altKey && e.key >= "1" && e.key <= "9") {
    const idx = Number(e.key) - 1;
    const target = state.tabs[idx];
    if (target) {
      e.preventDefault();
      // T1828: asking for a minimized pane by its number is an explicit restore (B183 (14): it flies
      // back from its chip). B183 (1): a keyboard jump lands with the landing light.
      if (target.minimized) restoreFromDock(target.tabId);
      else state.landOn(target.tabId);
    }
    return;
  }

  if (e.shiftKey && (e.key === "T" || e.key === "t")) {
    if (active) {
      e.preventDefault();
      void state.openTab(active.agentId, active.label, active.overrides);
    }
  }
}

/** Bind the shortcuts once; the context is read through a ref, so the overlay flags are always
 *  current (they used to re-bind the listener on every overlay open and close). */
export function useGlobalShortcuts(ctx: ShortcutContext): void {
  const latest = useRef(ctx);
  latest.current = ctx;
  useEffect(() => {
    const handler = (e: KeyboardEvent) => handleGlobalShortcut(e, latest.current);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
}
