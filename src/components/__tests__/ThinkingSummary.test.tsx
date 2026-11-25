// @vitest-environment jsdom
//
// s835 — thinking blocks are SUMMARIES, and Claude Code's own setting decides how they show.
//
// The facts this pins (docs, plus this session's jsonl):
//  * For Claude 5 the API returns thinking blocks with EMPTY text unless summaries were requested,
//    and the text that does come back is a SUMMARY written by another model — so "THINKING" was a
//    label claiming more than the launcher has.
//  * `showThinkingSummaries` (settings.json, any level) is what CC's terminal honours: true =
//    readable summary inline, false/absent = a collapsed "Thought for Ns" fold.
// s836 point 5 (owner decision) — the LAUNCHER FOLDS BY DEFAULT. `showThinkingSummaries` kept
// deciding the fold until s835, and with the owner's `true` every block in every pane came up
// expanded (his screenshot 16:19: a ~1000 px block for six lines of text). The setting now only
// says WHAT these blocks are - the label - and the fold is the launcher's own default plus his
// click.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const setting = { current: false };
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd === "cc_thinking_display") {
      return Promise.resolve({ show_summaries: setting.current, source: "~/.claude/settings.json" });
    }
    return Promise.resolve(null);
  }),
}));

import { AssistantThinkingMessage } from "../claude/messages/AssistantThinkingMessage";
import { __resetThinkingDisplayForTests, thoughtLabel } from "@/lib/thinking-display";

// L15 point 8c': the fold is every block's behaviour again.
const SUMMARY = Array.from(
  { length: 10 },
  (_, i) => `I am weighing approach ${i} against the others and picking the simpler one.`,
).join(" ");

beforeEach(() => {
  setting.current = false;
  __resetThinkingDisplayForTests();
});
afterEach(cleanup);

describe("a thinking block folds to one labelled line", () => {
  // L15 point 8c' (owner s845 09:44, the maintainer's words, translated): "Fold it the way it used to be - one
  // line saying 'Thinking' and as much of the thinking text as fits on it".
  it("says THINKING and shows the text on that same line", async () => {
    render(<AssistantThinkingMessage thinking={SUMMARY} />);
    const row = screen.getByTestId("thinking-toggle").textContent ?? "";
    expect(row).toContain("THINKING");
    expect(row).toContain("I am weighing approach 0");
  });

  it("showThinkingSummaries TRUE no longer expands it - the launcher folds by default", async () => {
    setting.current = true;
    render(<AssistantThinkingMessage thinking={SUMMARY} />);
    await waitFor(() =>
      expect(screen.getByTestId("thinking-toggle").textContent).toContain("THINKING"),
    );
    expect(screen.queryByTestId("thinking-body")).toBeNull();
  });

  it("folded by default, and a click opens it", async () => {
    render(<AssistantThinkingMessage thinking={SUMMARY} />);
    await waitFor(() => expect(screen.getByTestId("thinking-toggle")).toBeTruthy());
    expect(screen.queryByTestId("thinking-body")).toBeNull();
    fireEvent.click(screen.getByTestId("thinking-toggle"));
    expect(screen.getByTestId("thinking-body")).toBeTruthy();
  });

  it("a click can also FOLD it again — the chevron is never inert", async () => {
    render(<AssistantThinkingMessage thinking={SUMMARY} />);
    fireEvent.click(screen.getByTestId("thinking-toggle"));
    expect(screen.getByTestId("thinking-body")).toBeTruthy();
    fireEvent.click(screen.getByTestId("thinking-toggle"));
    expect(screen.queryByTestId("thinking-body")).toBeNull();
  });

  // The ~700 px of empty space under six lines: the body used the shared ANIMATED collapse (a grid
  // row animating 0fr -> 1fr) inside a virtuoso item, so the row was measured mid-animation and
  // `1fr` resolved against a stretched container. The body is plain conditional content now - its
  // height is its content, and there is no animated wrapper left to mis-measure.
  it("the expanded body is content-height: no animated wrapper, no fixed or min height", () => {
    render(<AssistantThinkingMessage thinking={SUMMARY} />);
    fireEvent.click(screen.getByTestId("thinking-toggle"));
    const body = screen.getByTestId("thinking-body") as HTMLElement;
    expect(body.className).not.toContain("lc-collapse");
    expect(body.style.height).toBe("");
    expect(body.style.minHeight).toBe("");
    expect(body.parentElement!.querySelector(".lc-collapse")).toBeNull();
  });

  it("an EMPTY block renders 'Thought …' with no expandable body, never a blank expander", () => {
    render(<AssistantThinkingMessage thinking="" durationMs={12_000} />);
    const line = screen.getByTestId("thinking-empty");
    expect(line.textContent).toBe("Thought for 12 s");
    expect(screen.queryByTestId("thinking-body")).toBeNull();
    expect(screen.queryByTestId("thinking-toggle")).toBeNull();
  });

  it("an empty block with no known duration claims no number", () => {
    render(<AssistantThinkingMessage thinking="   " />);
    expect(screen.getByTestId("thinking-empty").textContent).toBe("Thought");
  });
});

describe("thoughtLabel", () => {
  it("renders seconds, minutes, and nothing at all when the duration is unknown", () => {
    expect(thoughtLabel(3_000)).toBe("Thought for 3 s");
    // B585 (16): rounded up as Claude Code does (QA C06: 2086 ms read "Thought for 3s" there)
    expect(thoughtLabel(2_086)).toBe("Thought for 3 s");
    expect(thoughtLabel(125_000)).toBe("Thought for 2 min 5 s");
    expect(thoughtLabel(null)).toBe("Thought");
    expect(thoughtLabel(0)).toBe("Thought");
    expect(thoughtLabel(Number.NaN)).toBe("Thought");
  });
});
