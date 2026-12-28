// @vitest-environment jsdom
//
// T1876 - the New conversation style against the owner-ratified mock v8 (s851).
//   item 1: a tool_result carrying a base64 image renders as a thumbnail + its size, never the JSON.
// FAILS BEFORE: the opened row drew the Classic Read widget, which JSON.stringify-ed the content
// array (the owner's 295.7 kB of base64 on screen) and the row had no stat.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { PaneHeader } from "@/components/pane/PaneHeader";
import { __clearHandMemoryForTests, usePaneExpandStore } from "@/stores/paneExpandStore";
import type { Tab } from "@/stores/tabsStore";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),

  readFileBase64: vi.fn().mockResolvedValue({ mime: "image/png", data: "iVBORw0KGgo=" }),
}));

import { NewActionGroup, NewActionRow } from "@/components/conversation/NewConversation";
import type { GroupItem } from "@/lib/action-grouping";
import type { ObservabilityEvent } from "@/lib/tauri";
import { Messages } from "@/components/claude/Messages";
import { rowsFromTexts } from "@/lib/new-diff";
import type { RenderedMessage } from "@/lib/claude-session";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { __resetConversationStyleStoreForTests, useConversationStyleStore } from "@/stores/conversationStyleStore";
import type { ToolBlock } from "@/lib/conversation-new";
import { resultImages } from "@/lib/tool-result-images";

const S = "s-v8";
const inPane = (node: React.ReactNode) => <PaneSessionContext.Provider value={S}>{node}</PaneSessionContext.Provider>;

// A real PNG from the repo, in the exact shape Claude Code writes a Read of an image.
const PNG = readFileSync(resolve(__dirname, "../../../screenshots/state-2-dark.png"));
const PNG_B64 = PNG.toString("base64");

function imageRead(): ToolBlock {
  return {
    type: "tool_use",
    toolUseId: "img1",
    toolName: "Read",
    input: { file_path: "/tmp/image-cache/clipboard-1789.png" },
    result: {
      content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG_B64 } }],
      isError: false,
    },
  };
}

beforeEach(() => {
  __clearHandMemoryForTests(); // a row remembers its toggle by its call id (B879)
  cleanup();
  __resetConversationStyleStoreForTests();
  useConversationStyleStore.getState().setActionGroups("done"); // open while it runs: what this reads (the default folds it, B935)
  useObservabilityStore.setState({ eventsBySession: { [S]: [] } });
});

describe("item 1 - an image a tool returned", () => {
  it("decodes the size of every base64 image in a result", () => {
    const imgs = resultImages(imageRead().result!.content);
    expect(imgs).toHaveLength(1);
    expect(imgs[0]!.bytes).toBe(PNG.length);
    expect(imgs[0]!.mime).toBe("image/png");
  });

  it("the row states the picture's size and the opened row shows the picture, not the bytes", () => {
    render(inPane(<NewActionRow block={imageRead()} />));
    const kb = `${(PNG.length / 1024).toFixed(1)} kB`;
    expect(screen.getByTestId("nc-row-stat").textContent).toBe(`PNG ${kb}`);
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    const thumb = screen.getByTestId("image-thumb") as HTMLImageElement;
    expect(thumb.src.startsWith("data:image/png;base64,iVBOR")).toBe(true);
    const row = screen.getByTestId("nc-action-row");
    // The base64 lives only in the img src attribute - no text node carries it.
    expect(row.textContent).not.toContain("iVBOR");
    expect(row.textContent).not.toContain("base64");
    expect(row.textContent).toContain(kb);
  });

  it("a Read of an image file whose result carries no bytes reads the picture from disk", async () => {
    const block: ToolBlock = { ...imageRead(), result: { content: "Read image (12KB)", isError: false } };
    render(inPane(<NewActionRow block={block} />));
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    const thumb = (await screen.findByTestId("image-thumb")) as HTMLImageElement;
    expect(thumb.src).toBe("data:image/png;base64,iVBORw0KGgo=");
  });
});

// ---------------------------------------------------------------------------
// item 2 - the v8 anatomy: prose behind a rule, one box style, the diff box, red error rows
// FAILS BEFORE: the opened row was the Classic tool widget (no nc-diff / nc-out), and the final
// answer was drawn by the Classic final-answer frame (no nc-prose).
// ---------------------------------------------------------------------------

function edit(): ToolBlock {
  return {
    type: "tool_use",
    toolUseId: "e1",
    toolName: "Edit",
    input: { file_path: "/repo/src/Sheet.tsx", old_string: "old", new_string: "new1\nnew2" },
    result: {
      content: "ok",
      isError: false,
      meta: {
        structuredPatch: [
          { oldStart: 40, newStart: 40, lines: [" a", " b", " c", " d", " e", " f", " g", " h", "-old", "+new1", "+new2", " i"] },
          { oldStart: 100, newStart: 101, lines: [" x", "-y", "+z"] },
        ],
      },
    },
  };
}

const bash = (id: string, command: string, content: string, isError = false): ToolBlock => ({
  type: "tool_use",
  toolUseId: id,
  toolName: "Bash",
  input: { command },
  result: { content, isError },
});

describe("item 2 - the v8 anatomy", () => {
  it("rowsFromTexts diffs two fragments line by line, without inventing file line numbers", () => {
    const rows = rowsFromTexts("a\nb\nc", "a\nB\nc\nd");
    const kinds = Object.fromEntries(rows.map((r) => [r.text, r.t]));
    expect(kinds).toEqual({ a: "ctx", b: "del", B: "add", c: "ctx", d: "add" });
    expect(rows.every((r) => r.old === null && r.new === null)).toBe(true);
  });

  it("a changed line reads removed first, then added (the added line stood above the removed one)", () => {
    expect(rowsFromTexts('{ "next": 1751 }', '{ "next": 1752 }').map((r) => r.t)).toEqual(["del", "add"]);
    expect(rowsFromTexts("a\nb\nc", "a\nB\nc").map((r) => r.t)).toEqual(["ctx", "del", "add", "ctx"]);
  });

  it("an edit row starts collapsed (B168: the File diffs switch is gone); a click opens it", () => {
    render(inPane(<NewActionRow block={edit()} />));
    expect(screen.queryByTestId("nc-diff")).toBeNull();
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByTestId("nc-diff")).toBeTruthy();
  });

  it("the diff box: path header with +N -M, old/new numbers, -/+ rows, collapsed context, more hunks", () => {
    render(inPane(<NewActionRow block={edit()} />));
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    const box = screen.getByTestId("nc-diff");
    expect(box.textContent).toContain("Sheet.tsx");
    expect(box.textContent).toContain("+3");
    expect(box.textContent).toContain("-2");
    const lines = screen.getAllByTestId("nc-diff-line");
    const del = lines.find((l) => l.getAttribute("data-kind") === "del")!;
    const nums = del.querySelectorAll(".n");
    expect(nums[0]!.textContent).toBe("48");
    expect(nums[1]!.textContent).toBe("");
    const add = lines.filter((l) => l.getAttribute("data-kind") === "add");
    expect(add.map((l) => l.querySelectorAll(".n")[1]!.textContent)).toEqual(["48", "49"]);
    expect(screen.getByTestId("nc-diff-gap").textContent).toContain("5 unchanged lines");
    const more = screen.getByTestId("nc-diff-more");
    expect(more.textContent).toContain("1 more hunk");
    expect(more.textContent).toContain("show all");
    expect(box.textContent).not.toContain("z");
    fireEvent.click(more);
    expect(screen.getByTestId("nc-diff").textContent).toContain("z");
    expect(screen.queryByTestId("nc-diff-more")).toBeNull();
  });

  it("the row stat counts the applied patch, the same numbers the diff box shows (render check)", () => {
    const b = edit();
    // Whole blocks in the input (5 lines each) that differ in one line: the patch says +3 -2.
    b.input = { file_path: "/repo/src/Sheet.tsx", old_string: "a\nb\nc\nd\ne", new_string: "a\nb\nX\nd\ne" };
    render(inPane(<NewActionRow block={b} />));
    expect(screen.getByTestId("nc-row-stat").textContent).toBe("+3 -2");
  });

  it("every other tool opens into the same framed mono box", () => {
    const grep: ToolBlock = { type: "tool_use", toolUseId: "g1", toolName: "Grep", input: { pattern: "foo" }, result: { content: "a.ts:1:foo", isError: false } };
    render(
      inPane(
        <>
          <NewActionRow block={bash("b1", "ls", "one\ntwo")} forceOpen />
          <NewActionRow block={grep} forceOpen />
        </>,
      ),
    );
    const boxes = screen.getAllByTestId("nc-out");
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.className).toBe(boxes[1]!.className);
    expect(boxes[0]!.textContent).toBe("one\ntwo");
  });

  it("a Read opens into the box with the file's own line numbers in a column", () => {
    const r: ToolBlock = {
      type: "tool_use",
      toolUseId: "r1",
      toolName: "Read",
      input: { file_path: "/a.ts" },
      result: { content: "     7→const a = 1;\n     8→const b = 2;", isError: false },
    };
    render(inPane(<NewActionRow block={r} forceOpen />));
    const box = screen.getByTestId("nc-out");
    expect(box.querySelectorAll(".n")[0]!.textContent).toBe("7");
    expect(box.textContent).not.toContain("→");
  });

  it("an error row is red with its exit code, and the group header counts it in red", () => {
    // B484: two steps, so the card keeps its header (a one-step card is its row alone).
    render(
      inPane(
        <NewActionGroup
          items={[
            { kind: "tool", msgId: "m", block: bash("b1", "pnpm i", "ok") },
            { kind: "tool", msgId: "m", block: bash("b2", "pnpm lint", "Exit code 2\n3 errors", true) },
          ]}
        />,
      ),
    );
    const row = screen.getAllByTestId("nc-action-row").find((r) => r.getAttribute("data-nc-error") === "true")!;
    expect(row.getAttribute("data-nc-error")).toBe("true");
    expect(row.querySelector(".lc-nc-act")!.className).toContain("err");
    expect(row.querySelector("[data-testid='nc-row-stat']")!.textContent).toBe("exit 2 · 3 errors"); // B250 B20: with the reason
    expect(screen.getByTestId("nc-group-errors").className).toContain("lc-nc-gerr");
    // Render check: only the object ellipsizes, so a long command never hides its "exit N".
    const name = row.querySelector(".lc-nc-tn")!;
    expect(name.textContent).toContain("pnpm lint");
    expect(name.contains(row.querySelector("[data-testid='nc-row-stat']"))).toBe(false);
  });

  it("the agent's final answer is plain text behind a rule, not a card", () => {
    const msgs: RenderedMessage[] = [
      { id: "u1", role: "user", contentBlocks: [{ type: "text", text: "fix it" }], timestamp: 900, finalized: true },
      { id: "a2", role: "assistant", contentBlocks: [{ type: "text", text: "Done." }], timestamp: 1_600, finalized: true },
    ];
    render(inPane(<Messages messages={msgs} sessionId={S} />));
    expect(screen.getByTestId("nc-prose").textContent).toContain("Done.");
  });
});

// ---------------------------------------------------------------------------
// item 3 - Normal shows no token numbers at all
// FAILS BEFORE: the group header carried the "+1.8k" chip in Normal (the owner's "+654" shot), the
// right column showed with inline details on, and the opened row printed the measured tokens.
// ---------------------------------------------------------------------------

const USAGE_EVENTS: ObservabilityEvent[] = [
  { kind: "context_load", session_id: S, record_uuid: "u-md", label: "instructions", detail: "/repo/CLAUDE.md | Project", bytes: 5229, turn: 0, timestamp: 1 },
  { kind: "context_growth", session_id: S, fresh_tokens: 0, cache_creation_tokens: 0, cache_creation_5m: 0, cache_creation_1h: 0, cache_read_tokens: 9_998, input_tokens: 2, output_tokens: 100, api_call_id: "c1", turn: 1, timestamp: 1_000 },
  { kind: "tool", session_id: S, tool_use_id: "b1", tool_name: "Bash", summary: "", turn: 1, timestamp: 1_010 },
  { kind: "tool_result", session_id: S, tool_use_id: "b1", bytes: 1_800, is_error: false, turn: 1, timestamp: 1_310 },
  { kind: "context_growth", session_id: S, fresh_tokens: 0, cache_creation_tokens: 0, cache_creation_5m: 0, cache_creation_1h: 0, cache_read_tokens: 11_898, input_tokens: 2, output_tokens: 50, api_call_id: "c2", turn: 1, timestamp: 1_400 },
];

const TOKEN_NUMBER = /\+?≈?\d+(\.\d+)?k\b|tokens/;

// B264: the Debug usage view that showed them is gone, so no view shows them.
describe("item 3 - no token numbers in the stream", () => {
  beforeEach(() => {
    useObservabilityStore.setState({ eventsBySession: { [S]: USAGE_EVENTS } });
  });

  it("no chip, no usage column, no measured line - the duration stays", () => {
    const items: GroupItem[] = [{ kind: "tool", msgId: "m", block: bash("b1", "ls", "one") }];
    render(inPane(<NewActionGroup items={items} />));
    expect(screen.queryByTestId("nc-context-marker")).toBeNull();
    expect(screen.queryByTestId("nc-usage-column")).toBeNull();
    fireEvent.click(screen.getByTestId("nc-action-row").querySelector("button")!);
    expect(screen.queryByTestId("nc-detail-line")).toBeNull();
    expect(screen.getByTestId("nc-group").textContent).not.toMatch(TOKEN_NUMBER);
    const title = screen.getByTestId("nc-action-row").querySelector("button")!.getAttribute("title") ?? "";
    expect(title).not.toMatch(TOKEN_NUMBER);
    expect(title).toContain("took 0.3 s");
  });
});

// ---------------------------------------------------------------------------
// item 4 - "Expand all / Collapse all" in the pane header
// FAILS BEFORE: the header had no such control.
// ---------------------------------------------------------------------------

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "a",
  label: "a",
  status: "ready",
  overrides: {},
  session: { session_id: S, working_dir: "/repo", agent_id: "a" } as Tab["session"],
};

function header() {
  return (
    <PaneHeader
      tab={TAB}
      agent={{ id: "a" } as never}
      attention={{ kind: "quiet", ageMs: null, word: "", label: "", title: "" }}
      notifyEnabled
      onDetach={vi.fn()}
      onClose={vi.fn()}
      onToggleNotify={vi.fn()}
    />
  );
}

// B128 (owner 2026-10-12): the header button is gone - the command lives in the pane's ... menu.
describe("item 4 - expand / collapse all from the pane menu", { timeout: 20000 }, () => {
  beforeEach(() => {
    usePaneExpandStore.setState({ bySession: {} });
  });

  const press = async (name: "Expand all" | "Collapse all") => {
    fireEvent.keyDown(document.querySelector("[title='More actions']") as HTMLElement, { key: "Enter" });
    const item = await waitFor(() => screen.getByRole("menuitem", { name }));
    fireEvent.click(item);
  };

  it("opens every group and row of this pane, a hand toggle afterwards holds, the next press wins", async () => {
    // B484: two steps per card - a one-step card is its row alone, with no header to toggle.
    const g = (id: string): GroupItem[] => [
      { kind: "tool", msgId: "m", block: bash(id, `echo ${id}`, `out ${id}`) },
      { kind: "tool", msgId: "m", block: bash(`${id}b`, `echo ${id}b`, `out ${id}b`) },
    ];
    render(
      <>
        {header()}
        {inPane(
          <>
            <NewActionGroup items={g("x1")} />
            <NewActionGroup items={g("x2")} />
          </>,
        )}
        <PaneSessionContext.Provider value="other-pane">
          <NewActionGroup items={g("y1")} />
        </PaneSessionContext.Provider>
      </>,
    );
    expect(screen.queryByTestId("pane-expand-all")).toBeNull();
    // A group opens with its steps showing (B264: a constant), their bodies closed.
    expect(screen.getAllByTestId("nc-action-row")).toHaveLength(6);
    expect(screen.queryAllByTestId("nc-out")).toHaveLength(0);
    await press("Expand all");
    // THIS pane's row bodies open too; the other pane keeps its default.
    await waitFor(() =>
      expect(screen.getAllByTestId("nc-out").map((b) => b.textContent)).toEqual(["out x1", "out x1b", "out x2", "out x2b"]),
    );
    // A hand toggle after the command holds.
    fireEvent.click(screen.getAllByTestId("nc-group-header")[0]!);
    expect(screen.getAllByTestId("nc-action-row")).toHaveLength(4);
    // The next press closes everything of this pane; the other pane's group stays open.
    await press("Collapse all");
    await waitFor(() => expect(screen.queryAllByTestId("nc-action-row")).toHaveLength(2));
    fireEvent.click(screen.getAllByTestId("nc-group-header")[1]!);
    expect(screen.getAllByTestId("nc-action-row")).toHaveLength(4);
  });
});

// ---------------------------------------------------------------------------
// item 6 - hooks, reminders and Claude Code attachments: never drawn (B264: the Debug usage rows
// and the Settings switch that showed them are gone)
// FAILS BEFORE: Normal drew "Hook UserPromptSubmit" and "total_tokens_reminder" rows.
// ---------------------------------------------------------------------------

const MACHINERY_EVENTS: ObservabilityEvent[] = [
  { kind: "context_load", session_id: S, record_uuid: "u-hook", label: "hook", detail: "UserPromptSubmit", bytes: 700, turn: 1, timestamp: 950 },
  { kind: "context_load", session_id: S, record_uuid: "u-ttr", label: "total_tokens_reminder", detail: "", bytes: 160, turn: 1, timestamp: 960 },
];

const MACHINERY_MSGS: RenderedMessage[] = [
  { id: "u1", role: "user", contentBlocks: [{ type: "text", text: "fix it" }], timestamp: 900, finalized: true },
  { id: "m1", role: "user", contentBlocks: [{ type: "text", text: "REMINDER BODY" }], timestamp: 955, finalized: true, originLabel: "injected context" },
  { id: "a2", role: "assistant", contentBlocks: [{ type: "text", text: "Done." }], timestamp: 1_600, finalized: true },
];

describe("item 6 - machinery rows", () => {
  beforeEach(() => {
    useObservabilityStore.setState({ eventsBySession: { [S]: MACHINERY_EVENTS } });
  });

  it("hook rows, Claude Code attachments and injected-context messages are not drawn", () => {
    render(inPane(<Messages messages={MACHINERY_MSGS} sessionId={S} />));
    expect(screen.queryAllByTestId("nc-injection-row")).toHaveLength(0);
    expect(screen.queryByText("REMINDER BODY")).toBeNull();
    expect(screen.getByText("Done.")).toBeTruthy();
  });
});
