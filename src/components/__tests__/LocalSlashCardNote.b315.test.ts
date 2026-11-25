// @vitest-environment jsdom
//
// B315 (Mac QA run 2026-10-23, CC 2.1.309, C37): typing `/cost` (an alias of `/usage` in Claude
// Code's command list) left a note naming `/usage`, and both "opens as a card here in a moment"
// notes stayed in the conversation after the card had opened and closed, still promising it.
// FAILS BEFORE: the note said `/usage`; nothing took the promise back once the card was up.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const writeSession = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (...a: unknown[]) => writeSession(...a),
}));

import { handleLocalSlashCommand } from "@/components/pane-input/local-slash-command";
import { withoutCardPromiseNotes } from "@/lib/slash-fullscreen";
import type { SlashCommandItem } from "@/components/pane-input/SlashCommandPopover";
import type { RenderedMessage } from "@/lib/claude-session";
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
  { name: "usage", kind: "builtin", tui: true, description: "Show plan usage limits" },
  { name: "cost", kind: "builtin", aliasOf: "usage", description: "(alias of /usage) Show plan usage limits" },
];

let notes: string[] = [];
const onNote = (e: Event) => notes.push((e as CustomEvent<{ text: string }>).detail.text);

beforeEach(() => {
  notes = [];
  writeSession.mockClear();
  window.addEventListener("lc-system-msg", onNote);
});
afterEach(() => window.removeEventListener("lc-system-msg", onNote));

const sys = (id: string, text: string): RenderedMessage => ({
  id,
  role: "system",
  contentBlocks: [{ type: "system", text }],
  timestamp: 0,
  finalized: true,
});

describe("the full-screen card note (B315)", () => {
  it("names the command he typed, not the one it is an alias of", async () => {
    expect(await handleLocalSlashCommand("cost", "/cost", tab, cmds)).toBe(true);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^\/cost — /);
    expect(writeSession).toHaveBeenCalledWith("s-alpha", "/cost");
  });

  it("is taken back once the card is up", async () => {
    await handleLocalSlashCommand("usage", "/usage", tab, cmds);
    await handleLocalSlashCommand("cost", "/cost", tab, cmds);
    const other = sys("s-3", "⎯ Subagents stopped");
    const msgs = [sys("s-1", notes[0]), other, sys("s-2", notes[1])];
    expect(withoutCardPromiseNotes(msgs)).toEqual([other]);
    // Nothing else changes, and the array is the same object when there is nothing to drop.
    const plain = [other];
    expect(withoutCardPromiseNotes(plain)).toBe(plain);
  });
});
