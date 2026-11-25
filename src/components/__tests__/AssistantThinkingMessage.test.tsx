// @vitest-environment jsdom
//
// Component test for the thinking block (#7/#21, session 226/234) — part of the
// message-hierarchy the user flagged as "limping" (#6/#7/#8). Verifies the
// collapse/preview/toggle behavior. Markdown is mocked to isolate the logic.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { AssistantThinkingMessage } from "../claude/messages/AssistantThinkingMessage";

vi.mock("../claude/Markdown", () => ({ Markdown: () => null }));

// L15 point 8c' (owner ruling s845 09:44): the L13 length rule is gone - EVERY block folds again,
// whatever its length. The long fixture below stays only because it also pins the preview.
const FILLER = Array.from(
  { length: 10 },
  (_, i) => `filler sentence ${i} keeping this block above the inline threshold.`,
).join(" ");

afterEach(cleanup);

describe("AssistantThinkingMessage", () => {
  it("renders nothing when hidden; an EMPTY block is now its own state, not nothing", () => {
    // s835: for Claude 5 an empty thinking block is the NORMAL shape (the API omits the text
    // unless summaries are requested), so rendering nothing silently dropped a real turn fact.
    const { container: c2 } = render(<AssistantThinkingMessage thinking={FILLER} hideInTranscript />);
    expect(c2.firstChild).toBeNull();
    cleanup();
    render(<AssistantThinkingMessage thinking="" />);
    expect(screen.getByTestId("thinking-empty").textContent).toBe("Thought");
  });

  it("starts collapsed with a preview of the first line + expand affordance", () => {
    render(<AssistantThinkingMessage thinking={`first line\nsecond line\n${FILLER}`} />);
    expect(screen.getByText("first line")).toBeTruthy(); // preview
    expect(screen.getByTitle("Expand the thinking")).toBeTruthy();
  });

  it("toggles to expanded on click (preview hidden, title flips)", () => {
    render(<AssistantThinkingMessage thinking={`first line\nsecond line\n${FILLER}`} />);
    fireEvent.click(screen.getByTitle("Expand the thinking"));
    expect(screen.getByTitle("Collapse the thinking")).toBeTruthy();
    expect(screen.queryByText("first line")).toBeNull(); // preview removed when open
  });

  it("defaults to open in verbose / transcript mode (legacy hosts, s836 point 5 keeps these)", () => {
    render(<AssistantThinkingMessage thinking={`a line\n${FILLER}`} verbose />);
    expect(screen.getByTitle("Collapse the thinking")).toBeTruthy();
  });

  it("truncates a long preview with an ellipsis", () => {
    const longLine = "x".repeat(700);
    render(<AssistantThinkingMessage thinking={longLine} />);
    // preview = first 140 chars + "…"
    expect(screen.getByText(`${"x".repeat(140)}…`)).toBeTruthy();
  });
});
