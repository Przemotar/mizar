// B792 (report 2026-10-27-0922, his question "why does web search show me here?"): under Mizar's own
// "Searching the web …" row the pane drew Claude Code's raw tool row `Web Search("…")` (then, on an
// older Claude Code, the hint `(ctrl+b to run in background)` under it) as if it were the reply.
// The live-reply reader told a tool call by `Name(` with no space in the name; Claude Code draws its
// web tools as `Web Search(` and `Web Fetch(`. Fixtures web-search-*-2.1.334 (captured live, qa-run C53).
//
// FAILS BEFORE: both fixtures and the report's shape parsed to `Web Search("…")` as reply text.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { extractLiveReply } from "../pty-reply";

const FIXTURES = join(__dirname, "..", "tui-fixtures");
const screen = (name: string) => parseFixtureFile(readFileSync(join(FIXTURES, name), "utf8"), name).lines;

describe("B792 - a web tool's row is not the live reply", () => {
  it.each(["web-search-running-2.1.334.txt", "web-search-permission-2.1.334.txt"])("%s has no reply", (name) => {
    expect(extractLiveReply(screen(name))).toBeNull();
  });

  // the report's shot (0.1.78): the call row with the background hint wrapped under it
  it.each([
    ['● Web Search("Xcode release download simulator")', "  (ctrl+b to run in background)"],
    ['⏺ Web Fetch(https://example.com/notes)', "  ⎿  Fetching…"],
  ])("%s is a tool row", (row, under) => {
    expect(extractLiveReply(["❯ q", "", row, under, "", "✻ Metamorphosing… (1m 30s · ↓ 5.3k tokens)"])).toBeNull();
  });

  it("the reply above a web search is still mirrored, without the tool row", () => {
    const text = extractLiveReply(["❯ q", "", "● I will look that up now.", "", '● Web Search("tauri 2 release notes")', "  ⎿  Searching: tauri 2 release notes", "", "✻ Thinking… (3s)"]);
    expect(text).toBe("I will look that up now.");
  });

  it("prose that opens with two capitalised words and a bracket is still a reply", () => {
    expect(extractLiveReply(["❯ q", "", "● New York (the city) is larger than its state's capital.", "", "✻ Working… (3s)"])).toMatch(/^New York \(the city\)/);
  });
});
