// @vitest-environment jsdom
//
// B479 (owner 2026-11-07: "when I go into a subagent, the chip at the top should show the files
// changed by THAT subagent"). The header chip counts the open subagent's own calls; a subagent that
// changed nothing hides it (never the session's numbers there); closing the view brings the
// session's chip back as it was.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, act } from "@testing-library/react";

let resolveRead: ((v: unknown) => void) | null = null;
const changesCalls: unknown[][] = [];
let changesAnswer: ((args: unknown[]) => Promise<unknown>) | null = null;

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentTranscript: () =>
    new Promise((resolve) => {
      resolveRead = resolve;
    }),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  sessionChanges: (...args: unknown[]) => {
    changesCalls.push(args);
    return changesAnswer ? changesAnswer(args) : new Promise(() => {});
  },
}));

import { SubagentConversation, __resetSubagentCacheForTests } from "@/components/claude/SubagentViewer";
import { ChangesChip } from "../ChangesChip";
import { useChangesViewStore } from "@/stores/changesViewStore";
import type { Tab } from "@/stores/tabsStore";

const CWD = "/mock/alpha";
const TAB = { tabId: "tab-1", session: { session_id: "s1", working_dir: CWD } } as unknown as Tab;
const TARGET = { parentSessionId: "s1", agentId: "a1", title: "worker" };
const PANE = { tabId: "tab-1", cwd: CWD };

const edit = (id: string, path: string, oldS: string, newS: string) => [
  { role: "assistant", blocks: [{ kind: "tool_use", tool_name: "Edit", tool_use_id: id, tool_input: { file_path: path, old_string: oldS, new_string: newS } }], timestamp: null },
  { role: "user", blocks: [{ kind: "tool_result", tool_use_id: id, text: "The file has been updated." }], timestamp: null },
];
const payload = (messages: unknown[]) => ({ messages, path: "/mock/agent-a1.jsonl", model: null, description: "worker", agent_type: "general-purpose", last_activity_ms: 1 });
const TWO_FILES = payload([
  { role: "user", blocks: [{ kind: "text", text: "the brief" }], timestamp: null },
  ...edit("e1", "/mock/alpha/src/a.ts", "one", "uno\ndos"),
  ...edit("e2", "/mock/alpha/src/b.ts", "x\ny", "z"),
]);
const NOTHING = payload([{ role: "assistant", blocks: [{ kind: "text", text: "read only" }], timestamp: null }]);

const chip = () => screen.queryByTestId("changes-chip");

beforeEach(() => {
  resolveRead = null;
  changesCalls.length = 0;
  changesAnswer = null;
  __resetSubagentCacheForTests();
  useChangesViewStore.setState({ byTab: {} });
  // the session wrote 6 files (+428)
  useChangesViewStore.getState().setSummary("tab-1", { files: 6, added: 428, removed: 0 });
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});
afterEach(cleanup);

describe("B479 the header chip inside a subagent", () => {
  it("b479: shows the subagent's two files, and the session's again once the view closes", async () => {
    render(<ChangesChip tab={TAB} />);
    expect(chip()?.textContent).toContain("6 files");
    const view = render(<SubagentConversation target={TARGET} changesPane={PANE} />);
    // not read yet: hidden, not the session's numbers
    expect(chip()).toBeNull();
    await act(async () => {
      resolveRead?.(TWO_FILES);
    });
    await waitFor(() => expect(chip()?.textContent).toContain("2 files"));
    expect(chip()?.textContent).toContain("+3");
    expect(chip()?.textContent).toContain("−3");
    expect(chip()?.getAttribute("data-scope")).toBe("subagent");
    expect(chip()?.getAttribute("title")).toMatch(/this subagent changed/i);
    // the exact numbers are read from the subagent's own transcript
    expect(changesCalls.some((a) => a[4] === "a1")).toBe(true);
    view.unmount();
    expect(chip()?.textContent).toContain("6 files");
    expect(chip()?.textContent).toContain("+428");
    expect(chip()?.getAttribute("data-scope")).toBe("session");
    expect(useChangesViewStore.getState().byTab["tab-1"]?.subagent).toBeNull();
  });

  it("b479: a subagent that changed nothing hides the chip while its view is open", async () => {
    render(<ChangesChip tab={TAB} />);
    const view = render(<SubagentConversation target={TARGET} changesPane={PANE} />);
    await act(async () => {
      resolveRead?.(NOTHING);
    });
    await waitFor(() => expect(useChangesViewStore.getState().byTab["tab-1"]?.subagent?.summary).toEqual({ files: 0, added: 0, removed: 0 }));
    expect(chip()).toBeNull();
    view.unmount();
    expect(chip()?.textContent).toContain("6 files");
  });

  it("b479: Rust's answer for the subagent wins over the parsed window (a long run past the tail)", async () => {
    changesAnswer = async () => ({
      files: ["a.ts", "b.ts", "c.ts"].map((p) => ({ path: p, status: "M", added: 4, removed: 1, too_large: false, binary: false, before_source: "git", also_changed_by: [] })),
      since: null,
      has_backups: false,
      outside: 0,
      reason: null,
    });
    render(<ChangesChip tab={TAB} />);
    render(<SubagentConversation target={TARGET} changesPane={PANE} />);
    await act(async () => {
      resolveRead?.(TWO_FILES);
    });
    await waitFor(() => expect(chip()?.textContent).toContain("3 files"));
    expect(chip()?.textContent).toContain("+12");
    // the session's own exact numbers were never touched
    expect(useChangesViewStore.getState().byTab["tab-1"]?.exact).toBeNull();
  });

  it("b479: the subagent's numbers are read again once its Changes view closes", async () => {
    render(<ChangesChip tab={TAB} />);
    render(<SubagentConversation target={TARGET} changesPane={PANE} />);
    await act(async () => {
      resolveRead?.(TWO_FILES);
    });
    await waitFor(() => expect(chip()?.textContent).toContain("2 files"));
    const before = changesCalls.filter((c) => c[4] === "a1").length;
    act(() => useChangesViewStore.getState().open("tab-1"));
    expect(changesCalls.filter((c) => c[4] === "a1").length).toBe(before);
    act(() => useChangesViewStore.getState().close("tab-1"));
    expect(changesCalls.filter((c) => c[4] === "a1").length).toBe(before + 1);
  });

  it("b479: the detached window (no pane) publishes nothing", async () => {
    render(<SubagentConversation target={TARGET} />);
    await act(async () => {
      resolveRead?.(TWO_FILES);
    });
    expect(useChangesViewStore.getState().byTab["tab-1"]?.subagent ?? null).toBeNull();
  });
});
