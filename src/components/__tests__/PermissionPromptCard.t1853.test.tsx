// @vitest-environment jsdom
//
// T1853 (owner s850 20:27, screenshot `dangerous-rm-prompt-card.png`): Claude Code asked a
// subagent's dangerous-path permission ("Bash command · from the ui-worker agent", the command,
// "Dangerous rm operation on critical path: C:/demo", Yes / No) and the launcher card showed only
// "Do you want to proceed?" with Yes / No / "Chat about this" - no command, no reason, no agent,
// and an option the prompt does not have.
// FAILS BEFORE: the parse had no `source`/`permission`, so `withChatExitRow` appended the
// AskUserQuestion exit row and the card had no command, reason or asker to show.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { parseAuqMenu, parseAuqMenuWithScrollback } from "@/lib/pty-auq";
import { auqReduce, AUQ_INITIAL } from "@/lib/auq-lifecycle";

afterEach(cleanup);

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "..", "lib", "tui-fixtures", name), "utf8");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}

const SCREEN = fixture("permission-dangerous-rm.txt");
const noop = { onSelect: vi.fn(), onSubmitText: vi.fn(), onSubmit: vi.fn() };

describe("Claude Code's permission prompt card (T1853)", () => {
  it("offers exactly the prompt's options - never the AskUserQuestion exit row", () => {
    const parsed = parseAuqMenu(SCREEN)!;
    // the card goes through the lifecycle: a buffer card is held, then released
    let s = auqReduce(AUQ_INITIAL, { kind: "buffer-menu", menu: parsed });
    s = auqReduce(s, { kind: "hold-release" });
    expect(s.menu!.options.map((o) => o.label)).toEqual(["Yes", "No"]);
    // and on the repaint path of a card already on screen
    s = auqReduce(s, { kind: "buffer-menu", menu: parsed });
    expect(s.menu!.options.map((o) => o.label)).toEqual(["Yes", "No"]);
  });

  it("completes the title from the scrollback when a long command pushes it off the viewport", () => {
    // the owner's terminal: 21 rows, the rule and the title above them
    const cut = 4;
    const viewportOnly = parseAuqMenu(SCREEN.slice(cut))!;
    expect(viewportOnly.source).toBe("permission");
    expect(viewportOnly.permission!.tool).toBeNull();
    const m = parseAuqMenuWithScrollback(SCREEN.slice(cut), SCREEN.slice(0, cut))!;
    expect(m.permission).toMatchObject({ tool: "Bash command", agent: "ui-worker" });
    expect(m.permission!.reason).toBe("Dangerous rm operation on critical path: C:/demo");
  });

  // B585 review: rows are joined only at a provable cut; this transcribed screen proves none.
  it("shows who asks, the command row for row, the description and the reason", () => {
    const menu = parseAuqMenu(SCREEN)!;
    render(<PtyAuqPrompt menu={menu} {...noop} />);
    expect(screen.getByTestId("pty-auq-title").textContent).toBe("Permission");
    expect(screen.getByTestId("pty-auq-tag").textContent).toBe("Bash command");
    expect(screen.getByTestId("pty-auq-asker").textContent).toBe("from the ui-worker agent");
    const cmd = screen.getByTestId("pty-auq-command");
    expect(cmd.tagName).toBe("PRE");
    expect(cmd.className).toBe("lc-ask-code"); // the wrapped mono block (pre-wrap, overflow-wrap)
    expect(cmd.textContent).toContain("rm -rf C:/demo");
    expect(cmd.textContent!.split("\n").length).toBe(11);
    expect(screen.getByText("Stop my pid, restore config, copy captures, clean up")).toBeTruthy();
    expect(screen.getByTestId("pty-auq-reason").textContent).toBe(
      "Dangerous rm operation on critical path: C:/demo",
    );
    const rows = screen.getAllByTestId("pty-auq-option").map((b) => [b.querySelector(".lc-ask-key")?.textContent, b.querySelector(".words")?.textContent]);
    expect(rows).toEqual([["1", "Yes"], ["2", "No"]]);
    expect(screen.queryByText(/Chat about this/)).toBeNull();
    expect(document.body.textContent).not.toContain("Tab to amend"); // B585 (15)
  });

  it("names no asker when the title carries no agent", () => {
    const menu = parseAuqMenu(fixture("permission-prompt.txt"))!;
    render(<PtyAuqPrompt menu={menu} {...noop} />);
    expect(screen.queryByTestId("pty-auq-asker")).toBeNull();
    expect(screen.getByTestId("pty-auq-command").textContent).toBe('echo probe > "C:/tmp/s825-probe.txt"');
    expect(screen.queryByTestId("pty-auq-reason")).toBeNull();
  });

  it("leaves an AskUserQuestion card as it was", () => {
    const menu = parseAuqMenu(fixture("auq-menu.txt"))!;
    expect(menu.source).toBeUndefined();
    expect(menu.permission).toBeUndefined();
  });
});

// B70 (cc-update 2.1.291): three subagents asked at once and Claude Code's title row read
// `Bash command · from the general-purpose agent      1 of 3`. FAILS BEFORE: the count kept the
// agent pattern from matching, so the card's title was the whole padded row and the asker was
// "main session".
describe("several permission prompts waiting at once (B70)", () => {
  const STACKED = fixture("permission-stacked-subagents-2.1.291.txt");

  it("names the subagent and says how many prompts wait after this one", () => {
    const menu = parseAuqMenu(STACKED)!;
    render(<PtyAuqPrompt menu={menu} {...noop} />);
    expect(screen.getByTestId("pty-auq-title").textContent).toBe("Permission");
    expect(screen.getByTestId("pty-auq-tag").textContent).toBe("Bash command");
    expect(screen.getByTestId("pty-auq-asker").textContent).toBe("from the general-purpose agent");
    expect(screen.getByTestId("pty-auq-stack").textContent).toBe("2 more permissions wait after this one");
  });

  it("a single prompt shows no count", () => {
    render(<PtyAuqPrompt menu={parseAuqMenu(SCREEN)!} {...noop} />);
    expect(screen.queryByTestId("pty-auq-stack")).toBeNull();
  });

  it("a count that is not a real stack is left as drawn", () => {
    const lines = STACKED.map((l) => l.replace(/1 of 3\s*$/, "4 of 3"));
    expect(parseAuqMenu(lines)!.permission!.stack).toBeUndefined();
  });
});
