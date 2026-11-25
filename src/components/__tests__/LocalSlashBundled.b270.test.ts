// @vitest-environment jsdom
//
// B270 review: the `/` list now carries Claude Code's bundled skills and aliases as built-ins. FAILS
// BEFORE: `/simplify` drew the "no UI of its own / pane may be stuck" note, `/reset` (an alias of
// `/clear`) got that note instead of acting as `/clear`, and `/review` sent the launcher's own old
// review prompt instead of going to Claude Code (where it is an alias of `/code-review`).

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const writeSession = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (...a: unknown[]) => writeSession(...a),
}));

import { handleLocalSlashCommand } from "@/components/pane-input/local-slash-command";
import type { SlashCommandItem } from "@/components/pane-input/SlashCommandPopover";
import type { Tab } from "@/stores/tabsStore";

const tab: Tab = {
  tabId: "alpha",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s-alpha", working_dir: "/w", agent_id: "alpha" } as Tab["session"],
};

const cmds: SlashCommandItem[] = [
  { name: "simplify", kind: "builtin", description: "Clean up the changed code without changing behavior" },
  { name: "code-review", kind: "builtin", description: "Review the current diff or a PR for bugs and cleanups" },
  { name: "review", kind: "builtin", aliasOf: "code-review", description: "(alias of /code-review) Review the current diff" },
  { name: "clear", kind: "builtin", tui: true, description: "Start a new session with empty context" },
  { name: "reset", kind: "builtin", aliasOf: "clear", description: "(alias of /clear) Start a new session" },
  { name: "stickers", kind: "builtin", tui: true, description: "Order Claude Code stickers" },
];

let notes: string[] = [];
const onNote = (e: Event) => notes.push((e as CustomEvent<{ text: string }>).detail.text);

beforeEach(() => {
  notes = [];
  writeSession.mockClear();
  window.addEventListener("lc-system-msg", onNote);
});
afterEach(() => window.removeEventListener("lc-system-msg", onNote));

describe("bundled skills and aliases in the local slash handler (B270)", () => {
  it("a bundled skill goes to Claude Code silently", async () => {
    for (const n of ["simplify", "code-review"]) {
      expect(await handleLocalSlashCommand(n, `/${n}`, tab, cmds)).toBe(false);
    }
    expect(notes).toEqual([]);
    expect(writeSession).not.toHaveBeenCalled();
  });

  it("/review goes to Claude Code, no launcher prompt", async () => {
    expect(await handleLocalSlashCommand("review", "/review", tab, cmds)).toBe(false);
    expect(await handleLocalSlashCommand("review", "/review", tab, [])).toBe(false);
    expect(writeSession).not.toHaveBeenCalled();
    expect(notes).toEqual([]);
  });

  it("an alias acts as its command: /reset is /clear", async () => {
    expect(await handleLocalSlashCommand("reset", "/reset", tab, cmds)).toBe(true);
    expect(writeSession).toHaveBeenCalledWith("s-alpha", "/clear");
    expect(notes.some((t) => t.includes("starts a new conversation"))).toBe(true);
  });

  it("a command the launcher knows as a TUI command still gets its note", async () => {
    expect(await handleLocalSlashCommand("stickers", "/stickers", tab, cmds)).toBe(false);
    expect(notes.some((t) => t.includes("has no UI of its own"))).toBe(true);
  });
});
