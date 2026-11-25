// @vitest-environment jsdom
//
// s837 point 13 (owner, shot 4 vs the TUI) — Claude Code prints "Thinking for 13s…" and the WHOLE
// summary paragraph; the launcher rendered the same content as one cut-off "THINKING SUMMARY" row.
// What the setting may decide is the fold, never how much text there is.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue({ show_summaries: false, source: null }),
}));

import { AssistantThinkingMessage } from "../claude/messages/AssistantThinkingMessage";

const LONG = Array.from(
  { length: 12 },
  (_, i) => `Sentence ${i} of the summary, long enough that a 140-character preview cannot hold it.`,
).join(" ");

afterEach(cleanup);

describe("thinking block content (s837 point 13)", () => {
  it("expanded carries the WHOLE text — nothing sliced", () => {
    expect(LONG.length).toBeGreaterThan(900);
    render(<AssistantThinkingMessage thinking={LONG} />);
    fireEvent.click(screen.getByTestId("thinking-toggle"));
    const body = screen.getByTestId("thinking-body");
    expect(body.textContent?.length ?? 0).toBeGreaterThanOrEqual(LONG.length);
    expect(body.textContent).toContain("Sentence 11");
  });

  it("collapsed is the first line, marked as cut", () => {
    render(<AssistantThinkingMessage thinking={`first line\n${LONG}`} />);
    const row = screen.getByTestId("thinking-toggle").textContent ?? "";
    expect(row).toContain("first line");
    expect(row).not.toContain("Sentence 11");
  });

  it("the header shows a duration only when one was measured", () => {
    const { rerender } = render(<AssistantThinkingMessage thinking={LONG} />);
    expect(screen.queryByTestId("thinking-duration")).toBeNull();
    rerender(<AssistantThinkingMessage thinking={LONG} durationMs={13_000} />);
    expect(screen.getByTestId("thinking-duration").textContent).toContain("13");
  });
});
