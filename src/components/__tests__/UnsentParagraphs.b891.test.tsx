// @vitest-environment jsdom
//
// B891 (measured on Claude Code 2.1.353): a text of two paragraphs in Claude Code's own input line
// stands there with a blank row between them, and only the rows above it are read. FAILS BEFORE:
// "To input" moved the first paragraph and emptied the whole line, so the second was lost; a rewind
// to such a message brought back its first paragraph; an Esc before the reply brought back nothing.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  onComposer: null as null | ((text: string | null, cut?: boolean) => void),
  sendKeys: vi.fn(async (..._a: unknown[]) => undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(vi.fn())) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => Promise.resolve(cmd === "read_claude_md_size" ? 0 : cmd === "list_slash_commands" ? [] : null)),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readResumeTranscript: vi.fn(async () => []),
  backfillObservabilityFromTranscript: vi.fn(async () => undefined),
  ptySendKeys: h.sendKeys,
}));
vi.mock("@/components/terminal/PtyLiveStatus", () => ({
  PtyLiveStatus: (props: { onComposer?: (t: string | null, cut?: boolean) => void }) => {
    h.onComposer = props.onComposer ?? null;
    return null;
  },
}));
vi.mock("react-virtuoso", () => ({ Virtuoso: () => null }));

import { StreamView } from "../stream-view/StreamView";
import type { Tab } from "@/stores/tabsStore";
import { composerContent } from "@/lib/pty-activity";
import { restoredAfterInterrupt } from "@/lib/interrupt-restore";
import { driveRewind, type RewindIo } from "@/lib/rewind";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;
if (!("scrollTo" in Element.prototype)) (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};

const RULE = "─".repeat(100);
const FIRST = "first paragraph of the note";
const WHOLE = `${FIRST}\n\nsecond paragraph with the rest`;
/** Claude Code's rows for `text`, as 2.1.353 draws them. */
const box = (text: string) => ["", RULE, ...text.split("\n").map((l, i) => (i ? (l ? `  ${l}` : "") : `❯ ${l}`)), RULE, "  ⏵⏵ auto mode on (shift+tab to cycle)"];

const TAB = {
  tabId: "tab-b891", agentId: "alpha", label: "alpha", status: "ready", overrides: {},
  session: { session_id: "s-b891", working_dir: "/mock/alpha", agent_id: "alpha" },
} as unknown as Tab;

describe("B891: unsent text of two paragraphs", () => {
  const inserted: string[] = [];
  const onInsert = (e: Event) => {
    const d = (e as CustomEvent<{ content: string; handled?: boolean }>).detail;
    d.handled = true;
    inserted.push(d.content);
  };
  beforeEach(() => {
    vi.useFakeTimers();
    inserted.length = 0;
    h.sendKeys.mockClear();
    window.addEventListener("lc-insert-prompt", onInsert);
  });
  afterEach(() => {
    window.removeEventListener("lc-insert-prompt", onInsert);
    cleanup();
    vi.useRealTimers();
  });
  const bar = async (text: string) => {
    render(<StreamView tab={TAB} />);
    await act(async () => { await Promise.resolve(); });
    const read = composerContent(box(text)) as { typed: string | null; cut?: boolean };
    act(() => h.onComposer?.(read.typed, read.cut));
    act(() => { vi.advanceTimersByTime(1300); });
  };

  it("the bar never moves a part of it and empties the rest; Claude Code can set the whole aside", async () => {
    await bar(WHOLE);
    const move = screen.queryByTestId("tui-composer-move");
    if (move) fireEvent.click(move);
    expect(inserted).toEqual([]);
    expect(h.sendKeys).not.toHaveBeenCalled();
    expect(screen.getByTestId("tui-composer-banner").textContent).toContain(`${FIRST} …`);
    expect(screen.queryByTestId("tui-composer-copy")).toBeNull(); // it would copy a part and say "Copied"
    fireEvent.click(screen.getByTestId("tui-composer-stash"));
    expect(h.sendKeys.mock.calls).toEqual([["s-b891", "\x13", "input-stash"]]);
  });

  it("its Clear reaches past the part on the row", async () => {
    await bar(WHOLE);
    fireEvent.click(screen.getByTestId("tui-composer-clear"));
    expect(String(h.sendKeys.mock.calls[0]![1]).split("\x7f").length).toBeGreaterThan(4000);
  });

  it("one paragraph moves as before", async () => {
    await bar(FIRST);
    expect(screen.queryByTestId("tui-composer-stash")).toBeNull();
    fireEvent.click(screen.getByTestId("tui-composer-move"));
    expect(inserted).toEqual([FIRST]);
    expect(h.sendKeys.mock.calls[0]![2]).toBe("composer-move-to-input");
  });

  it("an Esc before the reply gives back the whole message, not only a one-paragraph one", () => {
    const read = composerContent(box(WHOLE)) as { typed: string | null; cut?: boolean };
    expect(restoredAfterInterrupt(read.typed, WHOLE, read.cut)).toBe(WHOLE);
    // the same first words without anything under them are not his message
    expect(restoredAfterInterrupt(FIRST, WHOLE)).toBeNull();
    expect(restoredAfterInterrupt("other words", WHOLE, true)).toBeNull();
  });

  it("a rewind to it gives back the whole message", async () => {
    let at: "main" | "list" | "confirm" | "after" = "main";
    const screens = {
      main: box(""),
      list: ["  Rewind", "", "  Restore the code and/or conversation to the point before…", "", `  ❯ ${FIRST}…`, "    No code changes", "", "    (current)", "", "  Enter to continue · Esc to cancel"],
      confirm: ["  Rewind", "", "  Restore to the point before you sent this message:", "", `  │ ${WHOLE.replace(/\n+/g, " ")}`, "  │ (5s ago)", "", "  ❯ 1. Restore conversation", "    2. Summarize from here", "    3. Summarize up to here", "    4. Never mind"],
      after: box(WHOLE),
    };
    const io: RewindIo = {
      read: () => ({ lines: screens[at], dimRows: screens[at].map(() => false) }),
      command: async () => { at = "list"; },
      keys: async (k) => { if (k === "\r") at = at === "list" ? "confirm" : "after"; },
      wait: async () => {},
    };
    expect(await driveRewind(io, { words: WHOLE, sameAfter: 0 }, "conversation")).toEqual({ ok: true, back: WHOLE });
  });
});
