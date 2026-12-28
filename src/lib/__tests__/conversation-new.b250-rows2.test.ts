// B250 (QA run against real Claude Code 2.1.303, 2026-10-19), second batch of tool-row findings.
// Record shapes are the `toolUseResult` objects Claude Code writes (measured in real transcripts,
// paths and URLs anonymised):
//   A16 (C05, C15, C16, C19): ToolSearch rows and header words that Claude Code never shows; a
//       WebFetch row without CC's "Received 577 bytes (200 OK)".
//   A17 (C15): a plan written to ~/.claude/plans/ read as a created project file "+1".
//   B17 (C30): a run_in_background Bash read "Ran sleep 40 · output 1 line", as if it had finished;
//       its completion row repeated "in background".
//   B19 (C44): a WebSearch row without CC's "Did 2 searches".

import { describe, it, expect } from "vitest";
import { buildGroupHeader, rowStat, rowTitle, type ToolBlock } from "@/lib/conversation-new";
import { groupActions, type GroupItem } from "@/lib/action-grouping";
import { backgroundRowName } from "@/lib/background-commands";
import type { RenderedMessage } from "@/lib/claude-session";

function block(toolName: string, id: string, input: Record<string, unknown>, result?: ToolBlock["result"]): ToolBlock {
  return { type: "tool_use", toolUseId: id, toolName, input, result } as ToolBlock;
}
const item = (b: ToolBlock): GroupItem => ({ kind: "tool", msgId: "m", block: b });
const headerText = (items: GroupItem[]) => buildGroupHeader(items).phrases.map((p) => p.text).join(" · ");

// C05 / C16: ToolSearch select:WebFetch, then the fetch itself.
const toolSearch = block("ToolSearch", "ts1", { query: "select:WebFetch", max_results: 1 }, {
  content: [{ type: "tool_reference", tool_name: "WebFetch" }],
  isError: false,
});
const fetch = block("WebFetch", "wf1", { url: "https://example.invalid/page", prompt: "Summarise" }, {
  content: "The page says hello.",
  isError: false,
  meta: { bytes: 577, code: 200, codeText: "OK", result: "The page says hello.", durationMs: 375, url: "https://example.invalid/page" },
});
const bigFetch = block("WebFetch", "wf2", { url: "https://example.invalid/doc" }, {
  content: "...",
  isError: false,
  meta: { bytes: 9341, code: 200, codeText: "OK", result: "...", durationMs: 375 },
});

describe("B250 A16 - Claude Code's ToolSearch is not drawn; a fetch says what came back", () => {
  it("the New style's card has no ToolSearch step", () => {
    const msgs = [
      {
        id: "m1",
        role: "assistant",
        timestamp: 0,
        contentBlocks: [toolSearch, fetch],
      },
    ] as unknown as RenderedMessage[];
    const units = groupActions(msgs);
    const names = units.flatMap((u) => (u.kind === "group" ? u.items.map((i) => (i.kind === "tool" ? i.block.toolName : "")) : []));
    expect(names).toEqual(["WebFetch"]);
  });
  it("the group header never names ToolSearch", () => {
    expect(headerText([item(toolSearch), item(fetch)])).toBe("Browsed the web");
  });
  it("a fetch's row carries CC's status and size", () => {
    expect(rowStat(fetch)).toEqual({ kind: "text", text: "200 OK · 577 bytes" });
    expect(rowStat(bigFetch)).toEqual({ kind: "text", text: "200 OK · 9.1 kB" });
  });
  it("a fetch answered with an HTTP error reads as one", () => {
    const notFound = block("WebFetch", "wf3", { url: "https://example.invalid/x" }, {
      content: "Not Found",
      isError: false,
      meta: { bytes: 120, code: 404, codeText: "Not Found" },
    });
    expect(rowStat(notFound)).toEqual({ kind: "error", text: "404 Not Found · 120 bytes" });
  });
});

// C15: Write in plan mode into Claude Code's plans folder (Windows and POSIX homes).
const PLAN_WIN = "D:\\mock\\u\\.claude\\plans\\hazy-dancing-deer.md";
const planWrite = block("Write", "pw1", { file_path: PLAN_WIN, content: "1. Create plan-out.txt containing the word done." }, {
  content: `File created successfully at: ${PLAN_WIN}`,
  isError: false,
  meta: { type: "create", filePath: PLAN_WIN, content: "1. Create plan-out.txt", structuredPatch: [], originalFile: null, userModified: false },
});
const planEdit = block("Edit", "pe1", { file_path: "/mock/u/.claude/plans/hazy-dancing-deer.md", old_string: "1.", new_string: "1. First" }, {
  content: "The file has been updated.",
  isError: false,
});
const projectWrite = block("Write", "w1", { file_path: "/mock/qa/C15/plan-out.txt", content: "done" }, {
  content: "File created successfully at: /mock/qa/C15/plan-out.txt",
  isError: false,
});

describe("B250 A17 - the plan Claude Code saves is not a project file", () => {
  it("its row says the plan was saved, with no line count", () => {
    expect(rowTitle(planWrite)).toMatchObject({ verb: "Plan saved", name: "hazy-dancing-deer.md" });
    expect(rowStat(planWrite)).toBeNull();
    expect(rowTitle(planEdit).verb).toBe("Plan updated");
  });
  it("the group header leaves it out of the created files", () => {
    expect(headerText([item(planWrite)])).toBe("Saved the plan");
    expect(headerText([item(planWrite), item(projectWrite)])).toBe("Created plan-out.txt · saved the plan");
  });
  // B786 (qa-run C15 on 2.1.332): Claude Code draws "Entered plan mode" for the call; the group named
  // the tool ("Saved the plan · EnterPlanMode")
  it("entering plan mode reads as Claude Code says it", () => {
    const enter = block("EnterPlanMode", "ep1", {}, { content: "Entered plan mode. You should now focus on exploring the codebase", isError: false });
    expect(headerText([item(enter), item(planWrite)])).toBe("Entered plan mode · saved the plan");
  });
  it("a file named like a plan elsewhere is still a project file", () => {
    const local = block("Write", "w2", { file_path: "/mock/qa/C15/plans/notes.md", content: "x" }, { content: "ok", isError: false });
    expect(rowTitle(local).verb).toBe("Created");
  });
});

// C30: Bash { command: "sleep 40", run_in_background: true } and CC's start note.
const bgStart = block("Bash", "b1", { command: "sleep 40", description: "Sleep 40 seconds in background", run_in_background: true }, {
  content: "Command running in background with ID: bxf5ctz08. Output is being written to: /mock/tmp/tasks/bxf5ctz08.output",
  isError: false,
  meta: { stdout: "", stderr: "", interrupted: false, backgroundTaskId: "bxf5ctz08" },
});
const movedToBg = block("Bash", "b2", { command: "pnpm build" }, {
  content: "Command running in background with ID: bto9f31iw.",
  isError: false,
  meta: { stdout: "", stderr: "", interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: "bto9f31iw", timedOutAfterMs: 120000 },
});

describe("B250 B17 - a background start does not read as finished", () => {
  it("its row says it started, in background, with no output size", () => {
    expect(rowTitle(bgStart)).toMatchObject({ verb: "Started", name: "sleep 40" });
    expect(rowStat(bgStart)).toEqual({ kind: "text", text: "in background" });
    expect(rowStat(movedToBg)).toEqual({ kind: "text", text: "in background" });
  });
  it("the group header says it was started, not run", () => {
    expect(headerText([item(bgStart)])).toBe("Started a command in background");
  });
  it("the completion row drops the model's own 'in background'", () => {
    expect(backgroundRowName("Sleep 40 seconds in background")).toBe("Sleep 40 seconds");
    expect(backgroundRowName("Run tests in the background")).toBe("Run tests");
    expect(backgroundRowName("Watch the build")).toBe("Watch the build");
    expect(backgroundRowName("in background")).toBe("in background");
  });
});

// C44: WebSearch's toolUseResult { query, results: [{ tool_use_id, content: [{ title, url }] }, "text"], durationSeconds, searchCount }.
const search = block("WebSearch", "s1", { query: "mock query" }, {
  content: 'Web search results for query: "mock query"',
  isError: false,
  meta: {
    query: "mock query",
    results: [
      { tool_use_id: "srvtoolu_a", content: [{ title: "A", url: "https://example.invalid/a" }, { title: "B", url: "https://example.invalid/b" }] },
      { tool_use_id: "srvtoolu_b", content: [{ title: "C", url: "https://example.invalid/c" }] },
      "Based on the search results, ...",
    ],
    durationSeconds: 7.1,
    searchCount: 2,
  },
});

describe("B250 B19 - a web search says how many searches and results", () => {
  it("reads CC's search count and the result links", () => {
    expect(rowStat(search)).toEqual({ kind: "text", text: "2 searches · 3 results" });
  });
  it("a search with no figures has no stat", () => {
    expect(rowStat(block("WebSearch", "s2", { query: "q" }, { content: "x", isError: false }))).toBeNull();
  });
});
