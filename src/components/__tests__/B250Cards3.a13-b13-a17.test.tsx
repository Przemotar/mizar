// @vitest-environment jsdom
//
// B250 A13 / B13 / A17 (QA run on Claude Code 2.1.303, cases C04, C40, C15).
//
// A13: a Write prompt for a 120-line file leaves only rows 114-120 on Claude Code's screen; the card
//      showed those 7 rows and no title. The transcript's pending call has the whole content.
// B13: while `/compact` ran the pane showed a model turn ("Blanching…", header "working"); after it,
//      the compact card was followed by "Compacted (ctrl+o to see full summary)", a dead shortcut.
// A17: plan mode answered on another model and the welcome block followed it (Haiku -> Sonnet ->
//      Haiku); Claude Code's own welcome block keeps the session's model.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { pendingWriteFile, PENDING_FILE_PREVIEW_ROWS } from "../conversation/pending-approval";
import type { RenderedMessage } from "@/lib/claude-session";
import type { AuqMenu } from "@/lib/pty-auq";
import { withToolUseWitness } from "@/lib/pty-auq/permission-witness";
import { compactPending, isCompactedStdout } from "@/lib/compact-card";
import { attentionState } from "@/lib/attention-state";
import { bannerModel, useLiveModelStore } from "@/stores/liveModelStore";
import { handleUserEvent } from "@/components/stream-view/handle-user-event";
import { handleSystemEvent } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import { withTurnOwner } from "@/__tests__/helpers/turn-owner";
import { usePaneActivityStore } from "@/stores/paneActivityStore";

afterEach(cleanup);

const LONG = Array.from({ length: 120 }, (_, i) => `row ${i + 1}`).join("\n") + "\n";

/** The card as the screen gave it in C04: no title row (scrolled off), the tail of the excerpt. */
const c04Menu: AuqMenu = {
  header: "Do you want to create long.txt?",
  source: "permission",
  permission: { tool: null, agent: null, command: null, description: null, reason: null },
  preamble: ["114 row 114", "115 row 115", "116 row 116", "117 row 117", "118 row 118", "119 row 119", "120 row 120"].join("\n"),
  options: [
    { index: 1, label: "Yes", selected: true },
    { index: 2, label: "Yes, and switch to accept edits" },
    { index: 3, label: "No" },
  ],
} as never;

const writeCall = (path: string, content: string, result?: unknown): RenderedMessage => ({
  id: `a-${path}`,
  role: "assistant",
  timestamp: 1,
  finalized: true,
  contentBlocks: [
    { type: "tool_use", toolUseId: `tu-${path}`, toolName: "Write", input: { file_path: path, content }, ...(result ? { result } : {}) } as never,
  ],
});

describe("B250 A13 - a Write card shows the whole file from the transcript", () => {
  const messages = [writeCall("/mock/qa/long.txt", LONG), writeCall("/mock/qa/short.txt", "hi")];

  // B585 second review (C): with the title row on screen (C04's tall screen has it off - that one
  // keeps the screen's rows, see below).
  const titled = { ...c04Menu, permission: { ...c04Menu.permission!, tool: "Create file", command: "long.txt" } } as AuqMenu;

  it("finds the pending Write the card asks about, numbered like Claude Code's excerpt", () => {
    const f = pendingWriteFile(titled, messages)!;
    expect(f).not.toBeNull();
    expect(f.title).toBe("Create file long.txt");
    expect(f.lineCount).toBe(120);
    const rows = f.text.split("\n");
    expect(rows[0]).toBe("  1 row 1");
    expect(rows[119]).toBe("120 row 120");
  });

  // B585 second review (C): the transcript lookup takes the witness's guards - title on screen, this
  // turn's calls only, no subagent out.
  it("no file with the title off screen, from an earlier turn, or while a subagent runs", () => {
    expect(pendingWriteFile(c04Menu, messages)).toBeNull();
    const userMsg: RenderedMessage = { id: "u-next", role: "user", timestamp: 2, finalized: true, contentBlocks: [{ type: "text", text: "next" }] };
    expect(pendingWriteFile(titled, [writeCall("/mock/qa/long.txt", LONG), userMsg])).toBeNull();
    const agent: RenderedMessage = {
      id: "a-agent",
      role: "assistant",
      timestamp: 1,
      finalized: true,
      contentBlocks: [{ type: "tool_use", toolUseId: "tu-agent", toolName: "Agent", input: {}, result: { content: [{ type: "text", text: "Async agent launched successfully." }] } } as never],
    };
    expect(pendingWriteFile(titled, [agent, ...messages])).toBeNull();
  });

  // B585 review (6): the transcript lookup never guesses either, and the witness's proven file wins.
  it("only the one Write the screen proves: exact path, visible rows; the witness's file first", () => {
    const srcB = { ...c04Menu, header: "Do you want to create b.ts?", preamble: "1 y", permission: { ...c04Menu.permission!, tool: "Create file", command: "src/b.ts" } } as AuqMenu;
    expect(pendingWriteFile(srcB, [writeCall("/mock/test/b.ts", "y")])).toBeNull();
    expect(pendingWriteFile(srcB, [writeCall("/mock/test/b.ts", "y"), writeCall("/mock/alpha/src/b.ts", "y")])?.text).toBe("1 y");
    const twoB = { ...srcB, permission: { ...srcB.permission!, command: "b.ts" } } as AuqMenu;
    expect(pendingWriteFile(twoB, [writeCall("/mock/a/b.ts", "y"), writeCall("/mock/c/b.ts", "y")])).toBeNull();
    // the visible rows 114-120 must be the call's rows
    expect(pendingWriteFile(titled, [writeCall("/mock/qa/long.txt", "other\n".repeat(120))])).toBeNull();
    const witnessed = withToolUseWitness({ ...c04Menu, permission: { ...c04Menu.permission!, tool: "Create file" } }, [
      { id: "tu-long", name: "Write", input: { file_path: "/mock/qa/long.txt", content: LONG } },
    ]);
    const stale = { title: "Create file long.txt", name: "long.txt", text: "1 stale", lineCount: 1 };
    render(<PtyAuqPrompt menu={witnessed} pendingFile={stale} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByTestId("pty-auq-file").textContent).toContain("  1 row 1");
  });

  it("no file for a call that already has its result, an Edit card, or no card", () => {
    const done = [writeCall("/mock/qa/long.txt", LONG, { content: "ok" })];
    expect(pendingWriteFile(c04Menu, done)).toBeNull();
    const edit = { ...c04Menu, header: "Do you want to make this edit to long.txt?", permission: { ...c04Menu.permission!, tool: "Edit file" } } as AuqMenu;
    expect(pendingWriteFile(edit, messages)).toBeNull();
    expect(pendingWriteFile(null, messages)).toBeNull();
  });

  // B585 (6) (QA C04 on 2.1.329): the file now comes from the open call (the witness) as well, the
  // head names it, and the fold says how much it hides ("+108 more lines").
  it("THE CASE: the card is titled 'Create file long.txt', folded to its first rows, with '+108 more lines'", () => {
    const witnessed = withToolUseWitness({ ...c04Menu, permission: { ...c04Menu.permission!, tool: "Create file" } }, [
      { id: "tu-long", name: "Write", input: { file_path: "/mock/qa/long.txt", content: LONG } },
    ]);
    render(<PtyAuqPrompt menu={witnessed} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByTestId("pty-auq-title").textContent).toBe("Permission · Create file");
    expect(screen.getByTestId("pty-auq-head-file").textContent).toBe("long.txt");
    expect(screen.getByTestId("pty-auq-file-title").textContent).toContain("Create file long.txt");
    const pre = screen.getByTestId("pty-auq-file");
    expect(pre.textContent!.split("\n")).toHaveLength(PENDING_FILE_PREVIEW_ROWS);
    expect(pre.textContent).toContain("  1 row 1");
    expect(pre.textContent).not.toContain("114 row 114");
    const more = screen.getByTestId("pty-auq-file-more");
    expect(more.textContent).toBe(`+${120 - PENDING_FILE_PREVIEW_ROWS} more lines`);
    fireEvent.click(more);
    expect(screen.getByTestId("pty-auq-file").textContent!.split("\n")).toHaveLength(120);
  });

  it("without the transcript's copy the card keeps the screen's excerpt", () => {
    render(<PtyAuqPrompt menu={c04Menu} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.queryByTestId("pty-auq-file-title")).toBeNull();
    expect(screen.getByTestId("pty-auq-file").textContent).toContain("114 row 114");
  });
});

const user = (text: string): RenderedMessage => ({ id: `u-${text}`, role: "user", timestamp: 1, finalized: true, contentBlocks: [{ type: "text", text }] });
const card: RenderedMessage = {
  id: "compact-1",
  role: "system",
  timestamp: 2,
  finalized: true,
  contentBlocks: [{ type: "compact", data: { label: "Conversation compacted", trigger: "manual", preTokens: 1, postTokens: 1, files: [], summary: null } }],
};

describe("B250 B13 - /compact is a compaction, not a model turn", () => {
  it("a /compact with no card after it is pending; the card or his next message ends it", () => {
    expect(compactPending([user("hello"), user("/compact")])).toBe(true);
    expect(compactPending([user("/compact keep the plan")])).toBe(true);
    expect(compactPending([user("/compact"), card])).toBe(false);
    expect(compactPending([user("/compact"), card, user("next")])).toBe(false);
    expect(compactPending([user("hello")])).toBe(false);
  });

  it("the header says 'compacting', with the working clock", () => {
    const now = 100_000;
    const activity = { lastActivityTs: now - 500, lastEndTurnTs: 1000, lastUserInputTs: now - 3000, compacting: true };
    const s = attentionState({ status: "ready", activity, menuOpen: false, seenAt: 0, now });
    expect(s.kind).toBe("working");
    expect(s.label).toBe("compacting 0:03");
    const plain = attentionState({ status: "ready", activity: { ...activity, compacting: false }, menuOpen: false, seenAt: 0, now });
    expect(plain.label).toBe("working 0:03");
  });

  it("the terminal's 'Compacted (ctrl+o …)' line is recognised, nothing else", () => {
    expect(isCompactedStdout("Compacted (ctrl+o to see full summary)")).toBe(true);
    expect(isCompactedStdout("Compacted")).toBe(false);
    expect(isCompactedStdout("Set model to Opus 5")).toBe(false);
  });

  const ctxStub = (cardId: string | null) => {
    const setMessages = vi.fn();
    return withTurnOwner({
      tab: { tabId: "t-b13", session: { session_id: "s" } },
      sessionId: "s",
      appendSystemMsg: vi.fn(),
      setTurnState: vi.fn(),
      setPtyActivity: vi.fn(),
      setStuckTurn: vi.fn(),
      dispatchAuq: vi.fn(),
      setMessages,
      pendingSkillBodyRef: { current: null },
      compactCardIdRef: { current: cardId },
      turnInProgressRef: { current: true },
    });
  };
  const stdoutRow = "<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>";

  it("THE CASE: the 'Compacted (ctrl+o …)' row folds into the open compact card (user record)", () => {
    const ctx = ctxStub("compact-1");
    handleUserEvent(ctx as unknown as StreamEventContext, { type: "user", message: { role: "user", content: stdoutRow } } as never);
    // every update the record made, applied to the conversation: nothing is added after the card
    const after = ctx.setMessages.mock.calls.reduce(
      (prev: RenderedMessage[], [fn]) => (typeof fn === "function" ? fn(prev) : fn),
      [card],
    );
    expect(after).toEqual([card]);
  });

  it("THE CASE: the same line as a system/local_command record draws no row either, and still ends the turn", () => {
    usePaneActivityStore.getState().clear("t-b13");
    const ctx = ctxStub("compact-1");
    handleSystemEvent(ctx as unknown as StreamEventContext, { type: "system", subtype: "local_command", content: stdoutRow } as never);
    expect(ctx.appendSystemMsg).not.toHaveBeenCalled();
    expect(ctx.turnInProgressRef.current === false || ctx.setTurnState.mock.calls.length > 0).toBe(true);
    // with no card open, the row is kept (nothing else would say it)
    const bare = ctxStub(null);
    handleSystemEvent(bare as unknown as StreamEventContext, { type: "system", subtype: "local_command", content: stdoutRow } as never);
    expect(bare.appendSystemMsg).toHaveBeenCalled();
  });
});

describe("B250 A17 - the welcome block keeps the session's model through plan mode", () => {
  it("THE CASE: Haiku confirmed, then plan mode answers on Sonnet - the block still says Haiku", () => {
    const sid = "s-a17";
    const set = useLiveModelStore.getState().setLiveModel;
    set(sid, { model: "claude-haiku-5-5", modelObserved: true, effort: null, effortSource: "unknown", mainModel: null });
    set(sid, { model: "claude-sonnet-5-5", modelObserved: true, effort: null, effortSource: "unknown", mainModel: null });
    const live = useLiveModelStore.getState().bySession[sid];
    expect(live?.model, "the status line follows the reply").toBe("claude-sonnet-5-5");
    expect(bannerModel(live)).toBe("claude-haiku-5-5");
  });

  it("a /model switch (mainModel) moves the block; an unconfirmed launch intent shows until a reply", () => {
    const sid = "s-a17b";
    const set = useLiveModelStore.getState().setLiveModel;
    set(sid, { model: "claude-opus-5-5", modelObserved: false, effort: null, effortSource: "unknown", mainModel: null });
    expect(bannerModel(useLiveModelStore.getState().bySession[sid])).toBe("claude-opus-5-5");
    set(sid, { model: "claude-haiku-5-5", modelObserved: true, effort: null, effortSource: "unknown", mainModel: null });
    set(sid, { model: "claude-haiku-5-5", modelObserved: true, effort: null, effortSource: "unknown", mainModel: "claude-opus-5" });
    expect(bannerModel(useLiveModelStore.getState().bySession[sid])).toBe("claude-opus-5");
  });
});
