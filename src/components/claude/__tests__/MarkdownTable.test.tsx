// @vitest-environment jsdom
//
// s836 point 19 (owner screenshot) — a 3-column table broke its short columns mid-word: headers
// "Cz|as" / "Pu|nkt", cells "16:|10", while the wide text column had slack.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { Markdown } from "@/components/claude/Markdown";
import { cellWrapStyle } from "@/components/claude/Markdown";

afterEach(cleanup);

const TABLE = [
  "| Time | Point | What happened |",
  "| --- | --- | --- |",
  "| 16:10 | 13 | Clear sent Ctrl+C mid-turn and stopped two subagents |",
  "| 16:21 | 15 | A new project ended immediately after the first message |",
].join("\n");

describe("markdown tables (s836 point 19)", () => {
  it("short header and time cells never wrap", () => {
    const { container } = render(<Markdown>{TABLE}</Markdown>);
    const ths = Array.from(container.querySelectorAll("th")) as HTMLElement[];
    expect(ths.map((t) => t.textContent)).toEqual(["Time", "Point", "What happened"]);
    expect(ths[0]!.style.whiteSpace).toBe("nowrap");
    expect(ths[1]!.style.whiteSpace).toBe("nowrap");
    // The wide column is allowed to wrap - on WORDS.
    expect(ths[2]!.style.whiteSpace).toBe("");
    expect(ths[2]!.style.wordBreak).toBe("normal");

    const firstRowCells = Array.from(
      container.querySelectorAll("tbody tr:first-child td"),
    ) as HTMLElement[];
    expect(firstRowCells[0]!.textContent).toBe("16:10");
    expect(firstRowCells[0]!.style.whiteSpace).toBe("nowrap");
    expect(firstRowCells[2]!.style.whiteSpace).toBe("");
  });

  it("no cell may break mid-word", () => {
    const { container } = render(<Markdown>{TABLE}</Markdown>);
    for (const cell of Array.from(container.querySelectorAll("th, td")) as HTMLElement[]) {
      expect(cell.style.wordBreak).toBe("normal");
      expect(cell.style.overflowWrap).toBe("normal");
    }
  });

  it("a table wider than the pane scrolls instead of being compressed", () => {
    const { container } = render(<Markdown>{TABLE}</Markdown>);
    const table = container.querySelector("table") as HTMLElement;
    expect(table.style.tableLayout).toBe("auto");
    expect(table.style.minWidth).toBe("100%");
    const wrapper = table.parentElement as HTMLElement;
    expect(wrapper.style.overflowX).toBe("auto");
  });

  it("cellWrapStyle: the rule is length + no spaces", () => {
    expect(cellWrapStyle("16:10").whiteSpace).toBe("nowrap");
    expect(cellWrapStyle("Time").whiteSpace).toBe("nowrap");
    expect(cellWrapStyle("a long cell with spaces in it").whiteSpace).toBeUndefined();
    expect(cellWrapStyle("aVeryLongTokenWithNoSpaces").whiteSpace).toBeUndefined();
  });
});
