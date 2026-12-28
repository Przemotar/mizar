// Session 234 (non-stop) — Slice 1 of the Hermes TUI-to-launcher UX addendum:
// a single typed registry as the source of truth for keyboard shortcuts (and,
// progressively, command-palette action metadata). Prevents the drift the old
// hardcoded `SHORTCUTS` array in ShortcutsHelp.tsx warned about ("Keep this list
// in sync with the handler in App.tsx").
//
// This first slice is metadata-only and does NOT change runtime semantics — the
// keyboard handler in App.tsx and CommandPalette dispatch stay as-is. ShortcutsHelp
// now renders from this registry, and invariant tests catch duplicate ids /
// per-scope combo collisions.

import { PRODUCT } from "@/lib/product";
import { formatShortcut, isMacPlatform } from "@/lib/platform-keys";

export type CommandCategory =
  | "Navigation"
  | "Sessions"
  | "File drawer";

/** A keyboard shortcut, documented once and consumed by the help overlay. */
export interface ShortcutDescriptor {
  /** Stable, unique, namespaced id (e.g. "nav.command-palette"). */
  id: string;
  /** Display combo, in press order (e.g. ["Ctrl", "K"]). `Ctrl` is the platform modifier (⌘ on
   *  macOS, as the handlers accept ctrlKey || metaKey); `Control` is the Control key on every
   *  platform (⌃ on macOS), for a binding that reads ctrlKey only (B327). */
  combo: string[];
  /** B331: the combo on Windows / Linux when it is not the Mac's combo read with Ctrl for ⌘ (Park:
   *  ⇧⌘↵ on a Mac, Alt+Shift+Enter elsewhere). Read through `comboFor`, never `combo` directly. */
  winCombo?: string[];
  /** Short human label. */
  label: string;
  /** Optional clarifying note. */
  notes?: string;
  /** Grouping for the help overlay + palette categorization. */
  category: CommandCategory;
}

/**
 * Canonical shortcut registry. Order within a category is the display order.
 * Add a shortcut here (not in a component) so the help overlay, command palette,
 * and future toolbar all stay in sync.
 */
export const SHORTCUTS: readonly ShortcutDescriptor[] = [
  // --- Navigation ---
  { id: "nav.command-palette", combo: ["Ctrl", "K"], label: "Open command palette", notes: "Jump to files, sessions, or actions", category: "Navigation" },
  { id: "nav.next-waiting", combo: ["Ctrl", "J"], label: "Go to the next session that needs you", notes: "The ones on the screen first", category: "Navigation" },
  { id: "nav.jump-tab", combo: ["Ctrl", "1-9"], label: "Jump to the Nth pane (in grid order)", category: "Navigation" },
  // s790: this used to be an unmodified Tab, which stopped Tab from moving focus for as long as any
  // session was waiting — the normal state of this app. Rebound so the standard focus key is the
  // user's again (WCAG 2.1.2).
  { id: "nav.toggle-sidebar", combo: ["Ctrl", "B"], label: "Show/hide sidebar", category: "Navigation" },
  // R26 (review 2026-09-29): it searches the transcripts on disk, not the open terminals.
  { id: "nav.cross-pane-search", combo: ["Ctrl", "Shift", "F"], label: "Search session history", notes: "Searches what every session said, across projects", category: "Navigation" },
  { id: "nav.open-settings", combo: ["Ctrl", ","], label: "Open settings", notes: "Attention, appearance, new sessions, tool approval, updates", category: "Navigation" },
  { id: "nav.mute-sounds", combo: ["Ctrl", "Alt", "M"], label: "Mute / unmute all sounds", notes: "The speaker button at the bottom of the sidebar; the same switch as Settings > Attention > Mute all sounds", category: "Navigation" },
  { id: "nav.profiler", combo: ["Ctrl", "Alt", "P"], label: "Open the profiler", notes: "Its own window: processes, IPC, the main thread and memory, with what looks wrong marked and a Report button", category: "Navigation" },
  { id: "nav.perf-hud", combo: ["Ctrl", "Shift", "P"], label: "Toggle the performance HUD", notes: "Per-process CPU/RSS, mounted cards in the active pane, scroll frame time, PTY rates", category: "Navigation" },
  { id: "nav.help", combo: ["?"], label: "Show this help", category: "Navigation" },
  { id: "nav.close-overlays", combo: ["Esc"], label: "Close open overlays", category: "Navigation" },

  // --- Sessions ---
  { id: "session.solo-pane", combo: ["Ctrl", "M"], label: "Maximize the active pane (solo)", notes: "The other sessions keep running - press again to restore the grid", category: "Sessions" },
  { id: "session.report", combo: ["Ctrl", "Alt", "R"], label: "Feedback", notes: "A problem or an idea: a screenshot + your words + the active pane's session details, saved to the reports folder (Settings > Interface > Reports); also the flag button in the sidebar", category: "Sessions" },
  { id: "session.close-tab", combo: ["Ctrl", "W"], label: "Close the active pane", category: "Sessions" },
  { id: "session.spawn", combo: ["Ctrl", "Shift", "T"], label: "Start another session in the active pane's project", notes: "With the model, effort and permission chosen in the active pane", category: "Sessions" },
  // B327: Control, not the platform modifier - on a Mac ⇧⌘↵ parks (composer-keys.ts checks Park
  // first), so the list named a key that parked; ⌃⇧↵ broadcasts there, as the send menu says.
  { id: "session.broadcast", combo: ["Control", "Shift", "Enter"], label: "Broadcast prompt to all ready sessions", notes: "Sends the same prompt to every ready pane", category: "Sessions" },
  // B331: Park was missing from the list. composer-keys.ts parks on ⇧⌘↵ on a Mac and on
  // Alt+Shift+Enter elsewhere (B197: Ctrl+Shift+Enter broadcasts there), as the send menu says.
  { id: "session.park", combo: ["Ctrl", "Shift", "Enter"], winCombo: ["Alt", "Shift", "Enter"], label: "Park the draft in this session's waiting room", notes: "Nothing is sent until you click Send on it; also in the send button's menu", category: "Sessions" },
  { id: "session.reload-agents", combo: ["Ctrl", "Shift", "R"], label: "Reload the project list", notes: `Re-reads agents-config.yaml without restarting ${PRODUCT}`, category: "Sessions" },
  { id: "session.command-history", combo: ["↑"], label: "Bash-style command history (when the textarea is empty)", notes: "Cycles through the last 50 commands of the pane; ↓ moves forward", category: "Sessions" },
  { id: "session.jump-prev-message", combo: ["Alt", "↑"], label: "Scroll to your previous message", notes: "In the active pane; also in the command palette", category: "Sessions" },
  { id: "session.jump-next-message", combo: ["Alt", "↓"], label: "Scroll to your next message", notes: "In the active pane; also in the command palette", category: "Sessions" },
  // R26 (review 2026-09-29): real keys that the help did not list. The "Plan Mode button", the
  // "Queue bar" (Ctrl+Enter) and "click 'notes' in status bar" entries named controls that no longer
  // exist and were removed; plan mode is the /plan command.
  { id: "session.send-override", combo: ["Alt", "Enter"], label: "Send the other way while a turn runs", notes: `Enter follows the project's default (send now, or queue for the next turn); ${formatShortcut("Alt+Enter")} does the other`, category: "Sessions" },
  { id: "session.minimize", combo: ["Ctrl", "Shift", "M"], label: "Minimize the active pane to the dock", notes: "The session keeps running; click it in the dock to bring it back", category: "Sessions" },
  { id: "session.export", combo: ["Ctrl", "Shift", "E"], label: "Export the active conversation (.md)", notes: "Downloads what the pane shows as a Markdown file; also in the pane's ⋯ menu and the command palette", category: "Sessions" },
  { id: "session.stash", combo: ["Ctrl", "S"], label: "Put the draft aside (stash)", notes: "In the input box: press again on an empty box to bring it back, as in Claude Code", category: "Sessions" },
  { id: "session.plan-mode", combo: ["/plan"], label: "Enter plan mode in the active session", notes: "Type it in the input box: Claude plans and does not edit files until you leave plan mode", category: "Sessions" },

  // --- File drawer ---
  { id: "drawer.switcher", combo: ["Edit / Diff / Preview"], label: "Segmented switcher in the drawer header", category: "File drawer" },
  { id: "drawer.save", combo: ["Ctrl", "S"], label: "Save current file", notes: "Only when the drawer is open and the buffer is dirty", category: "File drawer" },
  { id: "drawer.close", combo: ["Esc"], label: "Close drawer", notes: "Unsaved changes stay in memory; reopening continues where you left off", category: "File drawer" },
];

/** The combo a platform shows and answers: `winCombo` off the Mac when the entry has one. */
export function comboFor(s: ShortcutDescriptor, mac: boolean = isMacPlatform()): string[] {
  return !mac && s.winCombo ? s.winCombo : s.combo;
}

/** Category display order for the help overlay. */
export const CATEGORY_ORDER: readonly CommandCategory[] = [
  "Navigation",
  "Sessions",
  "File drawer",
];

/** Shortcuts grouped + ordered for the help overlay (derived from the registry). */
export function groupedShortcuts(): Array<{ group: CommandCategory; items: ShortcutDescriptor[] }> {
  return CATEGORY_ORDER.map((group) => ({
    group,
    items: SHORTCUTS.filter((s) => s.category === group),
  })).filter((g) => g.items.length > 0);
}
