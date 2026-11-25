// @vitest-environment jsdom
//
// T1849 item 6 (s850 ask-mode capture): the Write permission card showed the file it is about to
// create as ONE run of text ("4 |---|---|---| 5 | README roadmap | ...") with a sideways scrollbar.
// The preamble (the rows Claude Code draws above "Do you want to create ...?") was joined with "\n"
// and printed in a block that collapses whitespace. FAILS BEFORE: no `pty-auq-file` block exists and
// the note collapses its breaks; the body had no `overflow-x: hidden`.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { isFileExcerpt, type AuqMenu } from "@/lib/pty-auq";

afterEach(cleanup);

const noop = { onSelect: vi.fn(), onSubmitText: vi.fn(), onSubmit: vi.fn() };
const css = readFileSync(join(__dirname, "..", "..", "styles.css"), "utf8");

const FILE_ROWS = [
  "4 |---|---|---|",
  "5 | README roadmap | README.md:7 | Currency formatting for EUR and PLN |",
  "6 | README roadmap | README.md:8 | Dark mode toggle |",
].join("\n");

function menu(preamble: string): AuqMenu {
  return {
    header: "Do you want to create TODO.md?",
    options: [
      { index: 1, label: "Yes", selected: true },
      { index: 2, label: "No", selected: false },
    ],
    tabTitles: null,
    multiSelect: false,
    preamble,
  };
}

function rule(selector: string): string {
  const i = css.indexOf(`${selector} {`);
  expect(i).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf("}", i));
}

describe("the Write permission card shows the file as a readable preview (T1849 item 6)", () => {
  it("line-numbered rows are a file excerpt; prose is not", () => {
    expect(isFileExcerpt(FILE_ROWS)).toBe(true);
    expect(isFileExcerpt("Your next response will be slower.\nSwitch anyway?")).toBe(false);
    expect(isFileExcerpt("4 |---|")).toBe(false);
  });

  it("renders the excerpt row for row in a wrapped mono block", () => {
    render(<PtyAuqPrompt menu={menu(FILE_ROWS)} {...noop} />);
    const block = screen.getByTestId("pty-auq-file");
    expect(block.tagName).toBe("PRE");
    expect(block.textContent).toBe(FILE_ROWS);
    const r = rule(".lc-auq-file");
    expect(r).toMatch(/white-space:\s*pre-wrap/);
    expect(r).toMatch(/overflow-wrap:\s*anywhere/);
    expect(r).toMatch(/font-family:\s*var\(--font-mono\)/);
  });

  it("the card body never scrolls sideways, and a prose note keeps its line breaks", () => {
    expect(rule(".lc-auq > .lc-auq-body")).toMatch(/overflow-x:\s*hidden/);
    expect(rule(".lc-auq-note")).toMatch(/white-space:\s*pre-line/);
    render(<PtyAuqPrompt menu={menu("Your next response will be slower.\nSwitch anyway?")} {...noop} />);
    expect(screen.queryByTestId("pty-auq-file")).toBeNull();
  });
});
