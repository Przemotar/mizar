// @vitest-environment jsdom
//
// Component test for CollapsibleOutput (#15, session 226/234) — the shared
// collapse-to-one-liner behavior used by every tool widget (Read/Bash/Write/
// Edit/Generic). One test here covers the collapse UX everywhere + the
// "line/lines" pluralization edge cases.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { CollapsibleOutput } from "../claude/tools/CollapsibleOutput";

afterEach(cleanup);

const fiveLines = "L1\nL2\nL3\nL4\nL5";

describe("CollapsibleOutput", () => {
  it("shows content inline (no toggle) for <= 3 lines", () => {
    const { container } = render(<CollapsibleOutput content={"a\nb\nc"} />);
    expect(container.querySelector("pre")).not.toBeNull();
    expect(screen.queryByText(/Show/)).toBeNull();
  });

  it("collapses content > 3 lines and toggles on click", () => {
    const { container } = render(<CollapsibleOutput content={fiveLines} />);
    // collapsed: no <pre>, toggle visible
    expect(container.querySelector("pre")).toBeNull();
    // s811: the toggle also names the SIZE ("· N B/kB") — match the prefix.
    const toggle = screen.getByText(/^Show 5 lines · /);
    fireEvent.click(toggle);
    // expanded: <pre> present, label flips
    expect(container.querySelector("pre")).not.toBeNull();
    expect(screen.getByText("Collapse")).toBeTruthy();
  });

  it("does not render an empty <pre> for blank content", () => {
    const { container } = render(<CollapsibleOutput content="   " />);
    expect(container.querySelector("pre")).toBeNull();
  });

  it("pluralizes 'line/lines' correctly", () => {
    // s811: labels end with "· <size>" — match the line-count prefix.
    const cases: Array<[number, RegExp]> = [
      [4, /^Show 4 lines · /],
      [5, /^Show 5 lines · /],
      [14, /^Show 14 lines · /],
      [22, /^Show 22 lines · /],
      [25, /^Show 25 lines · /],
    ];
    for (const [n, label] of cases) {
      const { unmount } = render(<CollapsibleOutput content={fiveLines} lineCount={n} />);
      expect(screen.getByText(label), `lineCount=${n}`).toBeTruthy();
      unmount();
    }
  });

  it("always renders the summary node", () => {
    render(<CollapsibleOutput content={fiveLines} summary={<span>Read 5 lines</span>} />);
    expect(screen.getByText("Read 5 lines")).toBeTruthy();
  });

  // s797 — an output too large to send arrives as a NOTE naming the file that holds it. It used to
  // be rendered verbatim: a wall of text whose one useful line was a path the operator had to copy
  // out by hand. These pin the WIRING — a green parser test over an unwired component proves nothing.
  describe("a persisted (too-large) output", () => {
    const NOTE =
      "<persisted-output>\nOutput too large (51.5KB). Full output saved to: C:\\tmp\\tool-results\\b3.txt\n\nPreview (first 2KB):\nrow one\nrow two\n</persisted-output>";

    it("shows the size and opens the file on click instead of printing the path as prose", () => {
      const seen: string[] = [];
      const onOpen = (e: Event) => seen.push((e as CustomEvent).detail.path);
      window.addEventListener("lc-open-file-preview", onOpen);
      try {
        render(<CollapsibleOutput content={NOTE} />);
        expect(screen.getByText(/51\.5KB/)).toBeTruthy();
        // The button shows the FILE NAME; the full path stays in the title (and in the event).
        fireEvent.click(screen.getByTitle("C:\\tmp\\tool-results\\b3.txt"));
        expect(seen).toEqual(["C:\\tmp\\tool-results\\b3.txt"]);
      } finally {
        window.removeEventListener("lc-open-file-preview", onOpen);
      }
    });

    it("renders the preview as the output, and the wrapper never reaches the screen", () => {
      const { container } = render(<CollapsibleOutput content={NOTE} />);
      expect(container.textContent).toContain("row one");
      expect(container.textContent).not.toContain("persisted-output");
      expect(container.textContent).not.toContain("Preview (first");
    });

    it("an ordinary output is untouched by the persisted path", () => {
      // The regression that would matter most: breaking every normal tool output for a rare shape.
      const { container } = render(<CollapsibleOutput content={fiveLines} />);
      expect(container.textContent).not.toContain("Output too large");
      expect(screen.getByText(/Show 5 lines/)).toBeTruthy();
    });
  });
});
