// @vitest-environment jsdom
//
// B250 (QA run on Claude Code 2.1.303): the permission card as the QA run saw it - A1 the Bash card
// read as a question, A2 a stopped action left the card with no way forward, A12 the Edit excerpt
// carried CC's `╌` rules and no change colours.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { parseAuqMenu } from "@/lib/pty-auq";

afterEach(cleanup);

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "..", "lib", "tui-fixtures", name), "utf8");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}

const noop = { onSelect: vi.fn(), onSubmitText: vi.fn(), onSubmit: vi.fn() };

describe("the 2.1.303 permission card (B250)", () => {
  it("A1: the Bash prompt is a permission card - title, command, no Tip, no exit row, no footer as a description", () => {
    render(<PtyAuqPrompt menu={parseAuqMenu(fixture("permission-bash-2.1.303.txt"))!} {...noop} />);
    expect(screen.getByTestId("pty-auq-title").textContent).toBe("Permission");
    expect(screen.getByTestId("pty-auq-tag").textContent).toBe("Bash command");
    expect(screen.getByTestId("pty-auq-command").textContent).toBe("echo one >> note-b.txt");
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/Tip: auto mode/);
    expect(text).not.toMatch(/Chat about this/);
    expect(text).not.toMatch(/╌/);
    // The footer is no option's description, and the card adds no key line of its own.
    const descs = [...document.querySelectorAll(".lc-ask-row small")].map((d) => d.textContent ?? "");
    expect(descs.some((d) => /Esc to cancel/.test(d))).toBe(false);
    expect(text).not.toContain("Tab to amend");
    expect(screen.queryByTestId("pty-auq-keys")).toBeNull();
  });

  it("A12: the Edit excerpt has no rule rows and marks its - / + rows", () => {
    render(<PtyAuqPrompt menu={parseAuqMenu(fixture("permission-edit-2.1.303.txt"))!} {...noop} />);
    const file = screen.getByTestId("pty-auq-file");
    expect(file.textContent).not.toMatch(/╌/);
    expect([...file.querySelectorAll('[data-diff="del"]')].map((e) => e.textContent)).toEqual(["2 -two"]);
    expect([...file.querySelectorAll('[data-diff="add"]')].map((e) => e.textContent)).toEqual(["2 +TWO"]);
  });

  it("A2: a stopped action offers Try again", () => {
    const onRetry = vi.fn();
    render(
      <PtyAuqPrompt
        menu={parseAuqMenu(fixture("permission-bash-2.1.303.txt"))!}
        {...noop}
        notice={'Claude Code\'s cursor did not reach "No", so nothing was chosen. Check the terminal.'}
        onRetry={onRetry}
      />,
    );
    fireEvent.click(screen.getByTestId("pty-auq-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
