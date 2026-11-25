// B348: a box-drawn table typed as a plain message is found so the user bubble can set it on a grid.
import { describe, it, expect } from "vitest";
import { splitBoxRuns } from "@/lib/box-drawing";

const TABLE = ["┌─────┬─────┐", "│ a   │ b   │", "├─────┼─────┤", "│ 1   │ 2   │", "└─────┴─────┘"];
const join = (...l: string[]) => l.join("\n");

describe("B348 splitBoxRuns", () => {
  it("splits prose and a box table, and joining gives the message back", () => {
    const text = join("Here is the plan:", ...TABLE, "", "What do you think?");
    const segs = splitBoxRuns(text);
    expect(segs.map((s) => s.kind)).toEqual(["text", "box", "text"]);
    expect(segs[1].text).toBe(join(...TABLE));
    expect(segs.map((s) => s.text).join("\n")).toBe(text);
  });

  it("leaves a message without box-drawing characters as one text segment", () => {
    const text = join("first line", "| a | b |", "|---|---|", "| 1 | 2 |");
    expect(splitBoxRuns(text)).toEqual([{ kind: "text", text }]);
  });

  it("keeps a single line with a stray box character as prose", () => {
    const text = join("before ── after", "next line");
    expect(splitBoxRuns(text)).toEqual([{ kind: "text", text }]);
  });

  it("does not touch a table inside a code fence (CodeBlock draws it)", () => {
    const text = join("look:", "```", ...TABLE, "```", "done");
    expect(splitBoxRuns(text)).toEqual([{ kind: "text", text }]);
  });

  it("keeps sentences with a `──` dash on every line as prose (no line starts with a frame)", () => {
    const text = join("first ── second", "third ── a long sentence that should wrap");
    expect(splitBoxRuns(text)).toEqual([{ kind: "text", text }]);
  });

  it("keeps inline code holding tree characters as prose", () => {
    const text = join("see `├── src`", "and `└── tests`");
    expect(splitBoxRuns(text)).toEqual([{ kind: "text", text }]);
  });

  it("takes a tree whose lines start with frames", () => {
    const tree = join("├── src", "│   └── main.ts", "└── tests");
    expect(splitBoxRuns(join("layout:", tree)).map((s) => s.kind)).toEqual(["text", "box"]);
  });

  it("leaves a quoted table to Markdown's blockquote", () => {
    const text = join("> ┌─┐", "> └─┘");
    expect(splitBoxRuns(text)).toEqual([{ kind: "text", text }]);
  });

  it("a one-line ```x``` does not open a fence", () => {
    const segs = splitBoxRuns(join("run ```x``` first", "```y```", ...TABLE));
    expect(segs.map((s) => s.kind)).toEqual(["text", "box"]);
  });

  it("finds two tables separated by prose", () => {
    const segs = splitBoxRuns(join(...TABLE, "and", ...TABLE));
    expect(segs.map((s) => s.kind)).toEqual(["box", "text", "box"]);
  });
});
