// @vitest-environment jsdom
//
// B890 (measured on Claude Code 2.1.353): a prompt that comes while Claude Code's own input line holds
// unsent text takes no answer ("Send or clear your message to answer"). FAILS BEFORE: no reader knew
// the row, so the pane showed only the amber "Unsent text" row and nothing asked for him.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";

const sendKeys = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock("@/lib/tauri", async (orig) => ({ ...(await orig<Record<string, unknown>>()), ptySendKeys: sendKeys }));

import { useTabsStore } from "@/stores/tabsStore";
import { PtyAuqPrompt } from "@/components/prompts/PtyAuqPrompt";
import { askFromMenu } from "@/lib/activity-line";
import { heldQuestionFromScreen } from "@/lib/pty-auq";
import { inputClearKeys, moveInputLineToBox, stashInputLine, wholeOnScreen } from "@/lib/pty-auto-write";

const fixture = (name: string) =>
  fs.readFileSync(path.join(process.cwd(), "src/lib/tui-fixtures", `${name}-2.1.353.txt`), "utf8").split("\n---\n")[1]!.split("\n");

afterEach(() => {
  cleanup();
  sendKeys.mockClear();
});

describe("B890: a question Claude Code holds back", () => {
  it("is read from both screens, without the key row, the input line or the status line", () => {
    for (const [name, asks] of [["held-permission", "Do you want to proceed?"], ["held-question", "Which fruit?"]] as const) {
      const menu = heldQuestionFromScreen(fixture(name));
      expect(menu?.held, name).toBe("my unsent words");
      expect(menu!.header).toContain(asks);
      expect(menu!.header).not.toMatch(/Send or clear|unsent words|ctx:|╌/);
      // the sidebar names the question, not "Answer in the terminal"
      expect(askFromMenu(menu)).toEqual({ kind: "question", text: asks });
    }
  });

  it("is not made of a reply that quotes the row, nor of an empty screen", () => {
    const rule = "─".repeat(60);
    expect(heldQuestionFromScreen(["● Claude Code then says:", "  1. Yes", "  Send or clear your message to answer", "", "  and waits.", "", "", "", rule, "❯ ", rule])).toBeNull();
    expect(heldQuestionFromScreen([])).toBeNull();
  });

  it("a numbered list in the reply above it is not the question", () => {
    const lines = fixture("held-permission");
    const at = lines.findIndex((l) => l.includes("Bash(echo qa"));
    const menu = heldQuestionFromScreen([...lines.slice(0, at), "● The plan:", "  1. Read the file", "  2. Change it", "  3. Run the tests", ...lines.slice(at)]);
    expect(menu!.header).not.toContain("Read the file");
    expect(menu!.header).toContain("echo qa > note-a.txt");
    expect(askFromMenu(menu)).toEqual({ kind: "question", text: "Do you want to proceed?" });
  });

  it("text the screen shows only in part is set aside by Claude Code, never moved and cleared", () => {
    const lines = fixture("held-permission");
    const at = lines.findIndex((l) => l.includes("my unsent words"));
    const folded = heldQuestionFromScreen(lines.map((l) => l.replace("my unsent words", "[Pasted text #1 +66 lines]")))!;
    const twoParagraphs = heldQuestionFromScreen([...lines.slice(0, at + 1), "", "  a second paragraph", ...lines.slice(at + 1)])!;
    expect(wholeOnScreen(folded.held!, folded.heldCut)).toBe(false);
    expect(twoParagraphs.heldCut).toBe(true);
    expect(wholeOnScreen(twoParagraphs.held!, twoParagraphs.heldCut)).toBe(false);
    expect(moveInputLineToBox("s1", folded.held!)).toBe(false);
    expect(sendKeys).not.toHaveBeenCalled();
    render(<PtyAuqPrompt menu={folded} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} onFreeInput={vi.fn()} />);
    expect(screen.getByTestId("pty-auq-free-input").textContent).toBe("Set it aside for now");
    void stashInputLine("s1");
    expect(sendKeys).toHaveBeenCalledWith("s1", "\x13", "input-stash");
  });

  it("the card says why, offers one way on and no choice to click", () => {
    const free = vi.fn();
    render(<PtyAuqPrompt menu={heldQuestionFromScreen(fixture("held-permission"))!} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} onFreeInput={free} />);
    expect(screen.getByTestId("pty-auq-held").textContent).toContain('"my unsent words"');
    expect(screen.queryByTestId("pty-auq-unreadable")).toBeNull();
    expect(screen.queryAllByTestId("pty-auq-option")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("pty-auq-free-input"));
    expect(free).toHaveBeenCalledOnce();
  });

  it("empties Claude Code's line only once a message box took the words", () => {
    useTabsStore.setState({ tabs: [{ tabId: "t1", session: { session_id: "s1" } }] as never });
    expect(moveInputLineToBox("s1", "my unsent words")).toBe(false);
    expect(sendKeys).not.toHaveBeenCalled();
    const box = vi.fn((e: Event) => {
      (e as CustomEvent<{ handled?: boolean }>).detail.handled = true;
    });
    window.addEventListener("lc-insert-prompt", box);
    expect(moveInputLineToBox("s1", "my unsent words")).toBe(true);
    window.removeEventListener("lc-insert-prompt", box);
    expect((box.mock.calls[0]![0] as CustomEvent).detail).toMatchObject({ content: "my unsent words", tabId: "t1" });
    expect(sendKeys.mock.calls[0]).toEqual(["s1", inputClearKeys("my unsent words"), "composer-move-to-input"]);
  });
});
