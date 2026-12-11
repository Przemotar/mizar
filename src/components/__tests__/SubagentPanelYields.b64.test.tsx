// @vitest-environment jsdom
//
// B64 (owner report 2026-10-05 20:22): with a question card open, the subagents panel kept its place
// under it and the question had less room. Owner: the card reaches down to the status bar (which
// stays); the subagents panel steps aside while the question waits - only that panel.
//
// FAILS BEFORE: ContentWidthBlock had no `hidden`, and StreamView drew the panel whatever was open.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ContentWidthBlock } from "../pane/ContentWidthColumn";

afterEach(cleanup);

describe("B64 - the subagents panel steps aside for a question", () => {
  it("a hidden width block keeps its children mounted but is not drawn", () => {
    render(
      <ContentWidthBlock testId="subagents-width-block" hidden>
        <div data-testid="strip">panel</div>
      </ContentWidthBlock>,
    );
    const block = screen.getByTestId("subagents-width-block");
    expect(block.hidden).toBe(true);
    expect(screen.getByTestId("strip")).toBeTruthy();
  });

  it("an ordinary width block carries no hidden attribute", () => {
    render(<ContentWidthBlock>x</ContentWidthBlock>);
    expect(screen.getByTestId("content-width-block").hasAttribute("hidden")).toBe(false);
  });

  it("StreamView hides the subagents block exactly while the question card is the footer", () => {
    const src = readFileSync(join(__dirname, "..", "stream-view", "StreamView.tsx"), "utf8");
    // B127: the panel's box inside the shared bottom stack carries the flag now.
    expect(src).toContain('data-testid="subagents-width-block" className="lc-bstack-agents" hidden={(Boolean(ptyMenu) && !pluginTui && !usageTui) || undefined}>');
    // only that panel: the task list and the tray around it are not touched
    // B525 (S1): the task list sits in the same row, in a block of its own with no hidden flag
    expect(src).toContain('<div data-testid="tasks-width-block" className="lc-bstack-tasks">');
    expect(src).toMatch(/<TaskChecklist messages=\{messages\} older=\{olderHistoricRef\.current\} drawerKey=\{sessionId \?\? tab\.tabId\} \/>/);
  });
});
