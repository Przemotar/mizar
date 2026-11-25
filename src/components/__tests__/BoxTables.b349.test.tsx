// @vitest-environment jsdom
//
// B349 (b)(c): other agents' and sessions' messages set a box-drawn table on a grid as the user
// bubble does (B348), and a tree's root line goes with its tree.
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { AgentMessageBlock } from "../claude/messages/AgentMessageBlock";
import { CrossSessionMessageBlock } from "../claude/messages/CrossSessionMessageBlock";
import { splitBoxRuns } from "@/lib/box-drawing";

const TABLE = ["┌─────┬─────┐", "│ a   │ b   │", "├─────┼─────┤", "│ 1   │ 2   │", "└─────┴─────┘"].join("\n");
const body = `Results:\n${TABLE}\nDone.`;

describe("B349 (b) - box tables in other agents' and sessions' messages", () => {
  it("a subagent's message draws its table in the box font", () => {
    render(<AgentMessageBlock msg={{ from: "a1437a00d608c6824", body }} />);
    const pre = screen.getByTestId("agent-box-table");
    expect(pre.textContent).toBe(TABLE);
    expect(pre.getAttribute("style")).toMatch(/Menlo/);
    expect(screen.getByText("Results:")).toBeTruthy();
  });

  it("another session's message does too", () => {
    render(<CrossSessionMessageBlock msg={{ from: "uds:/mock/s", fromName: "beta", fromMode: null, body }} />);
    expect(screen.getByTestId("cross-session-box-table").textContent).toBe(TABLE);
  });
});

describe("B349 (c) - a tree's root line", () => {
  const tree = ["src/", "├── app.ts", "└── lib/", "    └── util.ts"];
  it("goes with the tree", () => {
    const segs = splitBoxRuns(["The layout:", ...tree].join("\n"));
    expect(segs).toEqual([
      { kind: "text", text: "The layout:" },
      { kind: "box", text: tree.join("\n") },
    ]);
  });

  it("is not taken across a blank line, nor out of a quote", () => {
    expect(splitBoxRuns(["src/", "", ...tree.slice(1)].join("\n"))[0]).toEqual({ kind: "text", text: "src/\n" });
    expect(splitBoxRuns(["> quoted", ...tree.slice(1)].join("\n"))[0]).toEqual({ kind: "text", text: "> quoted" });
  });
});
