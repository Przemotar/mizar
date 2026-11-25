// Audit L6 (s850): Context panel labels. FAILS BEFORE: the helpers did not exist; the panel cut
// every label at its END ("environment transcript attach...", "C:\Users\prz...").

import { describe, it, expect } from "vitest";
import { splitForMiddle, tildeHome } from "../path-display";

describe("tildeHome", () => {
  it("replaces the home folder on Windows, Linux and macOS, and nothing else", () => {
    expect(tildeHome("C:\\Users\\someone\\.claude\\CLAUDE.md")).toBe("~\\.claude\\CLAUDE.md");
    expect(tildeHome("/home/someone/.claude/CLAUDE.md")).toBe("~/.claude/CLAUDE.md");
    expect(tildeHome("/Users/someone/proj")).toBe("~/proj");
    expect(tildeHome("CLAUDE.md (user) C:\\Users\\someone\\x.md")).toBe("CLAUDE.md (user) ~\\x.md");
    expect(tildeHome("D:\\work\\repo")).toBe("D:\\work\\repo");
    expect(tildeHome("transcript attachment")).toBe("transcript attachment");
  });
});

describe("splitForMiddle", () => {
  it("keeps a path's file name as the tail", () => {
    expect(splitForMiddle("~\\.claude\\CLAUDE.md")).toEqual(["~\\.claude", "\\CLAUDE.md"]);
  });
  it("keeps the last word of a phrase as the tail", () => {
    expect(splitForMiddle("environment transcript attachment")).toEqual(["environment transcript", " attachment"]);
  });
  it("a single short word has no tail; a long unbroken one keeps its end", () => {
    expect(splitForMiddle("date")).toEqual(["date", ""]);
    const [head, tail] = splitForMiddle("a".repeat(30) + "END_OF_IT", 12);
    expect(head + tail).toBe("a".repeat(30) + "END_OF_IT");
    expect(tail.length).toBe(6);
    expect("END_OF_IT".endsWith(tail)).toBe(true);
  });
});
