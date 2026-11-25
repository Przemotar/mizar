// @vitest-environment jsdom
//
// L15 point 8c' (owner ruling s845 09:44) REVERSES L13 point 1. His words, translated: "Drop the
// rule. Fold it the way it used to be - one line saying 'Thinking' and as much of the thinking
// text as fits on it."
//
// So there is no length rule and no second shape: a SHORT summary - the very fixture L13 rendered
// expanded with an eyebrow - folds exactly like a long one. FAILS BEFORE this batch: the short
// block rendered as `thinking-inline` with `thinking-eyebrow` and no toggle.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue({ show_summaries: false, source: null }),
}));

import { AssistantThinkingMessage } from "../claude/messages/AssistantThinkingMessage";

// The median block on his transcript (a171d5ad): three lines, ~370 chars — the shape L13 singled out.
const SHORT =
  "I am checking the guard first, because the panel never read that field and the value was in the file all along. " +
  "Then I will run the affected tests only.";

afterEach(cleanup);

describe("every thinking block folds to one line (L15 point 8c')", () => {
  it("THE REVERSAL: a short summary folds, with the label and its text on one line", () => {
    render(<AssistantThinkingMessage thinking={SHORT} />);
    expect(screen.queryByTestId("thinking-inline")).toBeNull();
    expect(screen.queryByTestId("thinking-eyebrow")).toBeNull();
    const row = screen.getByTestId("thinking-toggle").textContent ?? "";
    expect(row).toContain("THINKING");
    expect(row).toContain("I am checking the guard first");
    // folded = the body is not in the document until it is clicked
    expect(screen.queryByTestId("thinking-body")).toBeNull();
  });

  it("a click opens the same short block, and another closes it", () => {
    render(<AssistantThinkingMessage thinking={SHORT} />);
    fireEvent.click(screen.getByTestId("thinking-toggle"));
    expect(screen.getByTestId("thinking-body")).toBeTruthy();
    fireEvent.click(screen.getByTestId("thinking-toggle"));
    expect(screen.queryByTestId("thinking-body")).toBeNull();
  });

  it("the verbose / transcript toggle is untouched: it still opens the block", () => {
    render(<AssistantThinkingMessage thinking={SHORT} verbose />);
    expect(screen.getByTestId("thinking-body")).toBeTruthy();
  });
});
