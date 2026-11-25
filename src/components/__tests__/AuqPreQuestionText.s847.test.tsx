// @vitest-environment jsdom
//
// T1771 (report: why did the session's opening message not show up?)
//
// BOOT s847: the model wrote the whole first message (campaign, phase, plan, alerts) and called
// AskUserQuestion in the SAME turn. He saw the question card and nothing else.
//
// The card's three hypotheses, settled by reading the two paths this fixture drives:
//
//   (a) "the renderer replaces/hides the text block when a tool_use follows it" — REFUTED at the
//       block renderer (`Messages.AssistantBlock` renders every text block), but TRUE one level
//       up: a turn PAUSED on a question is `turnInProgress`, so `computeFinalTextIdxs` promotes
//       NO prose, and unpromoted prose goes through `IntermediateBlock` — a 💬 one-liner whenever
//       collapse is on (density mode, a background pane, or the display switch). The text the
//       question refers to is exactly the text that must not be a one-liner.
//   (b) scroll theft — not reproduced here and not needed to explain the report.
//   (c) "re-rendered away after the tool_result" — REFUTED: nothing removes a text unit.
//
//   And the PTY half, which explains why he saw NO text at all rather than a one-liner: while a
//   turn is paused on a question Claude Code writes NOTHING to the JSONL (measured s839), so the
//   stream has no message to render. The buffer's copy lives in `menu.pendingText` — and the card
//   showed it only for an UNREADABLE menu (s845's "do not repeat the message" ruling, which was
//   about the case where the stream DOES have it).

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import type { AuqMenu } from "@/lib/pty-auq";

afterEach(cleanup);

const noop = { onSelect: vi.fn(), onSubmitText: vi.fn(), onSubmit: vi.fn() };

function menu(extra: Partial<AuqMenu> = {}): AuqMenu {
  return {
    header: "What do we do this session?",
    options: [
      { index: 1, label: "Plan A", selected: true },
      { index: 2, label: "Chat about this", selected: false },
    ],
    tabTitles: null,
    multiSelect: false,
    pendingText: "BOOT s847: campaign, phase, plan, alerts — the message he never saw.",
    ...extra,
  };
}

describe("T1771 — the text before a question stays visible", () => {
  it("PTY: with nothing in the transcript yet, the card shows Claude's message", () => {
    render(<PtyAuqPrompt menu={menu()} streamHasText={false} {...noop} />);
    expect(screen.getByTestId("pty-auq-context").textContent).toContain("BOOT s847");
  });

  it("...and stops showing it the moment the stream can (s845: never repeated)", () => {
    render(<PtyAuqPrompt menu={menu()} streamHasText {...noop} />);
    expect(screen.queryByTestId("pty-auq-pending-text")).toBeNull();
  });

  it("an unreadable menu keeps its copy whatever the stream has", () => {
    render(<PtyAuqPrompt menu={menu({ source: "unreadable", options: [] })} streamHasText {...noop} />);
    expect(screen.getByTestId("pty-auq-context").textContent).toContain("BOOT s847");
  });
});
