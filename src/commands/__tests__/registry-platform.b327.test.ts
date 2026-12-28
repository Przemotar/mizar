// @vitest-environment jsdom
//
// B327 (Mac scenarios 2026-10-23): the shortcut list named Broadcast ⌘⇧Enter on a Mac, and on a
// Mac ⌘⇧Enter parks (composer-keys.ts checks Park first). Every registry combo is formatted the
// way each platform shows it, turned back into the keystroke that label describes, and pressed
// against the handler that owns it: the label must name the key that does the thing.

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

let mac = true;
vi.mock("@/lib/open-session-item", () => ({ goToNextWaiting: vi.fn() }));
vi.mock("@/lib/platform-keys", async (orig) => ({
  ...(await orig<typeof import("@/lib/platform-keys")>()),
  isMacPlatform: () => mac,
}));
const closeTabWithConfirm = vi.fn();
const openReportForCurrentPane = vi.fn();
const toggleSoundsMuted = vi.fn();
const openProfilerWindow = vi.fn(async () => "detached_profiler_main");
const jumpUserMessage = vi.fn();
const exportConversation = vi.fn();
vi.mock("@/lib/close-guard", () => ({ closeTabWithConfirm: (id: string) => closeTabWithConfirm(id) }));
vi.mock("@/lib/profiler-window", () => ({ openProfilerWindow: () => openProfilerWindow() }));
vi.mock("@/lib/report-events", () => ({ openReportForCurrentPane: () => openReportForCurrentPane() }));
vi.mock("@/lib/attention", () => ({ toggleSoundsMuted: () => toggleSoundsMuted(), waitingTabs: () => [] }));
vi.mock("@/lib/pane-actions", () => ({
  jumpUserMessage: (...a: unknown[]) => jumpUserMessage(...a),
  exportConversation: (...a: unknown[]) => exportConversation(...a),
}));
vi.mock("@/components/ui/Dialog", () => ({ anyDialogOpen: () => false }));
const pushStash = vi.fn(() => 1);
vi.mock("@/lib/draft-store", () => ({ pushStash: (...a: unknown[]) => pushStash(...(a as [])), popStash: () => null, stashCount: () => 0 }));

import { SHORTCUTS, comboFor } from "../registry";
import { formatShortcut } from "@/lib/platform-keys";
import { sendMenuRows } from "@/lib/send-menu";
import { handleGlobalShortcut, type ShortcutContext } from "@/lib/app-shell/global-shortcuts";
import { makeComposerKeyHandler, type ComposerKeyContext } from "@/components/pane-input/composer-keys";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { goToNextWaiting } from "@/lib/open-session-item";
import { usePerfHudStore } from "@/stores/perfHudStore";
import { useAgentsStore } from "@/stores/agentsStore";

type Platform = "mac" | "win";
interface Press { key: string; code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }

/** The keystroke a label describes, read the way a person reads it on that platform. */
function pressFor(label: string, platform: Platform): Press {
  const p: Press = { key: "", code: "", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
  let rest: string;
  if (platform === "mac") {
    const mods: Record<string, keyof Press> = { "⌘": "metaKey", "⌃": "ctrlKey", "⇧": "shiftKey", "⌥": "altKey" };
    let i = 0;
    while (i < label.length && mods[label[i]]) (p[mods[label[i++]]] as boolean) = true;
    rest = label.slice(i);
    expect(/Ctrl|Cmd|Shift|Alt/.test(rest), `a Mac label spells a modifier as a word: "${label}"`).toBe(false);
  } else {
    const parts = label.split("+");
    rest = parts.pop() ?? "";
    for (const m of parts) {
      if (m === "Ctrl") p.ctrlKey = true;
      else if (m === "Shift") p.shiftKey = true;
      else if (m === "Alt") p.altKey = true;
      else throw new Error(`not a Windows modifier: "${m}" in "${label}"`);
    }
  }
  if (rest === "↵" || rest === "Enter") p.key = "Enter";
  else if (rest === "1-9") p.key = "1";
  else if (rest === "↑") p.key = "ArrowUp";
  else if (rest === "↓") p.key = "ArrowDown";
  else if (/^[A-Z]$/.test(rest)) p.key = p.shiftKey ? rest : rest.toLowerCase();
  else p.key = rest;
  if (/^[A-Z]$/i.test(rest)) p.code = `Key${rest.toUpperCase()}`;
  return p;
}

const globalEvent = (p: Press) => new KeyboardEvent("keydown", { ...p, cancelable: true });

function shellCtx(): ShortcutContext {
  return {
    overlayOpen: false,
    togglePalette: vi.fn(),
    toggleShortcuts: vi.fn(),
    toggleSettings: vi.fn(),
    toggleSearch: vi.fn(),
    toggleSidebar: vi.fn(),
  };
}

const store = {
  landOn: vi.fn(),
  restoreTab: vi.fn(),
  minimizeTab: vi.fn(),
  toggleSolo: vi.fn(),
  openTab: vi.fn(() => Promise.resolve()),
};
const perfToggle = vi.fn();
const refreshAgents = vi.fn(() => Promise.resolve());

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
  useTabsStore.setState({
    tabs: [{ tabId: "t1", agentId: "alpha", label: "alpha", status: "ready", overrides: {}, session: { session_id: "s1", agent_id: "alpha", working_dir: "/mock/alpha", spawned_at: "" } }],
    activeTabId: "t1",
    ...store,
  } as never);
  usePerfHudStore.setState({ toggle: perfToggle } as never);
  useAgentsStore.setState({ refresh: refreshAgents } as never);
});

/** What the window-wide handler must do for each id it owns. */
const GLOBAL: Record<string, (c: ShortcutContext) => unknown> = {
  "nav.command-palette": (c) => c.togglePalette,
  "nav.next-waiting": () => goToNextWaiting,
  "nav.jump-tab": () => store.landOn,
  "nav.toggle-sidebar": (c) => c.toggleSidebar,
  "nav.cross-pane-search": (c) => c.toggleSearch,
  "nav.open-settings": (c) => c.toggleSettings,
  "nav.mute-sounds": () => toggleSoundsMuted,
  "nav.profiler": () => openProfilerWindow,
  "nav.perf-hud": () => perfToggle,
  "nav.help": (c) => c.toggleShortcuts,
  "session.solo-pane": () => store.toggleSolo,
  "session.report": () => openReportForCurrentPane,
  "session.close-tab": () => closeTabWithConfirm,
  "session.spawn": () => store.openTab,
  "session.reload-agents": () => refreshAgents,
  "session.jump-prev-message": () => jumpUserMessage,
  "session.jump-next-message": () => jumpUserMessage,
  "session.minimize": () => store.minimizeTab,
  "session.export": () => exportConversation,
};

/** The composer's keys: which of its callbacks the keystroke must reach. */
type ComposerSpies = { broadcastSend: ReturnType<typeof vi.fn>; parkCurrentText: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn>; setStashDepth: ReturnType<typeof vi.fn> };
const COMPOSER: Record<string, keyof ComposerSpies> = {
  "session.broadcast": "broadcastSend",
  "session.stash": "setStashDepth",
  "session.send-override": "send",
  "session.park": "parkCurrentText",
};

/** Not a keystroke a handler here can be asked about, with the reason. */
const NOT_PRESSED = new Set([
  "nav.close-overlays", // Esc: each overlay's own Dialog
  "session.command-history", // ↑ on an empty box: needs a history (PaneInput tests)
  "session.plan-mode", // a typed command
  "drawer.switcher", // the drawer's buttons
  "drawer.save", // the drawer's editor
  "drawer.close",
]);

function composer(): { spies: ComposerSpies; handler: ReturnType<typeof makeComposerKeyHandler> } {
  const spies: ComposerSpies = { broadcastSend: vi.fn(() => Promise.resolve()), parkCurrentText: vi.fn(), send: vi.fn(() => Promise.resolve()), setStashDepth: vi.fn() };
  const noop = vi.fn();
  const ctx = {
    tab: { tabId: "t1" } as Tab,
    text: "a draft",
    setText: noop, setCursorPos: noop, inputRef: { current: null },
    atOpen: false, atMatches: [], atIndex: 0, setAtIndex: noop, setAtDismissed: noop, insertFilePath: noop,
    slashOpen: false, filteredCommands: [], filter: "", slashIndex: 0, setSlashIndex: noop, setSlashDismissed: noop, insertCommand: noop,
    editingQueued: null, cancelQueuedEdit: noop, ghost: null, ccSuggestion: null, acceptSuggestion: noop,
    historyOffset: -1, setHistoryOffset: noop,
    ...spies,
  } as unknown as ComposerKeyContext;
  return { spies, handler: makeComposerKeyHandler(ctx) };
}
const composerEvent = (p: Press) => ({ ...p, preventDefault: vi.fn() }) as unknown as ReactKeyboardEvent<HTMLTextAreaElement>;

describe.each<Platform>(["mac", "win"])("B327 every shortcut label names the key that works (%s)", (platform) => {
  beforeEach(() => {
    mac = platform === "mac";
  });

  it("every registry id is pressed against its handler, or listed as not pressable", () => {
    const unclassified = SHORTCUTS.map((s) => s.id).filter((id) => !GLOBAL[id] && !COMPOSER[id] && !NOT_PRESSED.has(id));
    expect(unclassified).toEqual([]);
  });

  for (const s of SHORTCUTS.filter((x) => GLOBAL[x.id])) {
    it(`${s.id}: the window's handler answers "${formatShortcut(comboFor(s, platform === "mac"), platform === "mac")}"`, () => {
      const c = shellCtx();
      handleGlobalShortcut(globalEvent(pressFor(formatShortcut(comboFor(s, platform === "mac"), platform === "mac"), platform)), c);
      const want = GLOBAL[s.id](c);
      expect(want).toHaveBeenCalledTimes(1);
      // and nothing else the window answers fired with it
      const others = [...new Set(Object.values(GLOBAL).map((f) => f(c)))].filter((spy) => spy !== want) as Array<ReturnType<typeof vi.fn>>;
      expect(others.filter((spy) => spy.mock.calls.length > 0).map((spy) => spy.getMockName())).toEqual([]);
    });
  }

  for (const s of SHORTCUTS.filter((x) => COMPOSER[x.id])) {
    it(`${s.id}: the composer answers "${formatShortcut(comboFor(s, platform === "mac"), platform === "mac")}" and nothing else`, () => {
      const { spies, handler } = composer();
      handler(composerEvent(pressFor(formatShortcut(comboFor(s, platform === "mac"), platform === "mac"), platform)));
      for (const [name, spy] of Object.entries(spies)) {
        expect(spy, `${name} for ${s.id}`).toHaveBeenCalledTimes(name === COMPOSER[s.id] ? 1 : 0);
      }
    });
  }

  it("Broadcast is the send menu's Broadcast key, and Park's key parks and does not broadcast", () => {
    const rows = sendMenuRows({ sendDefault: "send-now", mac: platform === "mac", readyPeers: 2, canSend: true, canPark: true });
    const broadcast = SHORTCUTS.find((s) => s.id === "session.broadcast")!;
    const label = formatShortcut(broadcast.combo, platform === "mac");
    expect(label).toBe(platform === "mac" ? "⌃⇧↵" : "Ctrl+Shift+Enter");
    expect(label).toBe(rows.find((r) => r.id === "broadcast")!.keys);
    const parkKeys = rows.find((r) => r.id === "park")!.keys!;
    expect(label).not.toBe(parkKeys);
    // the send menu's Park key, as written there (⇧⌘↵ in Apple's order on the Mac)
    const parkPress = platform === "mac"
      ? { key: "Enter", code: "", ctrlKey: false, metaKey: true, shiftKey: true, altKey: false }
      : pressFor(parkKeys, "win");
    const { spies, handler } = composer();
    handler(composerEvent(parkPress));
    expect(spies.parkCurrentText).toHaveBeenCalledTimes(1);
    expect(spies.broadcastSend).not.toHaveBeenCalled();
  });

  // B331: Park was missing from the shortcut list. Its entry names the platform's own Park key,
  // the same key the send menu writes, spelled the same (B356: Apple's modifier order, ⇧⌘↵).
  it("Park is in the list with the platform's Park key, the send menu's key", () => {
    const park = SHORTCUTS.find((s) => s.id === "session.park");
    expect(park, "a session.park entry").toBeDefined();
    const label = formatShortcut(comboFor(park!, platform === "mac"), platform === "mac");
    expect(label).toBe(platform === "mac" ? "⇧⌘↵" : "Alt+Shift+Enter");
    const rows = sendMenuRows({ sendDefault: "send-now", mac: platform === "mac", readyPeers: 2, canSend: true, canPark: true });
    const menu = rows.find((r) => r.id === "park")!.keys!;
    expect(label).toBe(menu);
  });
});

describe("B327 formatShortcut: Control is the Control key", () => {
  it("Control is ⌃ on a Mac and Ctrl elsewhere; Ctrl / Mod stay the platform modifier", () => {
    expect(formatShortcut("Control+U", true)).toBe("⌃U");
    expect(formatShortcut("Control+U", false)).toBe("Ctrl+U");
    expect(formatShortcut(["Ctrl", "K"], true)).toBe("⌘K");
    expect(formatShortcut("Mod+Shift+M", false)).toBe("Ctrl+Shift+M");
  });

  it("an Enter in a combo is ↵ on a Mac; a lone Enter stays a word", () => {
    expect(formatShortcut("Mod+Enter", true)).toBe("⌘↵");
    expect(formatShortcut("Alt+Enter", true)).toBe("⌥↵");
    expect(formatShortcut("Enter", true)).toBe("Enter");
    expect(formatShortcut("Mod+Enter", false)).toBe("Ctrl+Enter");
  });
});
