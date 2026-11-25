// @vitest-environment jsdom
// B493 (16): a background command's notice is one line on its row; the whole (multi-line) command
// opens with the row, and the full text is the row's tooltip.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { BackgroundTurnRow } from "@/components/claude/BackgroundTurnRow";

const turn = {
  start: 0,
  end: 2,
  replyStart: 2,
  hiddenTools: 1,
  summary: 'Background command "cd /mock/alpha && node build.mjs',
  fullSummary: 'Background command "cd /mock/alpha && node build.mjs\necho done" completed (exit code 0)',
  timestamp: Date.now(),
};

describe("B493 background row summary", () => {
  afterEach(cleanup);
  it("closed: the first line, the whole command in the tooltip", () => {
    const { container } = render(<BackgroundTurnRow turn={turn} expanded={false} onToggle={() => {}} />);
    const label = container.querySelector(".lc-fold-label")!;
    expect(label.textContent).toBe(turn.summary);
    expect(label.getAttribute("title")).toBe(turn.fullSummary);
  });
  it("open: the whole command, wrapped", () => {
    const { container } = render(<BackgroundTurnRow turn={turn} expanded onToggle={() => {}} />);
    const label = container.querySelector(".lc-fold-label")!;
    expect(label.textContent).toBe(turn.fullSummary);
    expect(label.classList.contains("lc-bg-turn-full")).toBe(true);
  });
});
