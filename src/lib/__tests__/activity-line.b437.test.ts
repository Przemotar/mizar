// B437: the activity line - what line a state gets, the tool row read from a record, the ask read
// from a card's menu, the bounds on the words.
import { afterEach, describe, expect, it } from "vitest";
import {
  activityLine,
  activityText,
  askFromMenu,
  ARG_MAX,
  maskSecrets,
  oneLine,
  relativeToCwd,
  sameAsk,
  startsTurn,
  THINKING,
  toolFromContent,
  toolResultFacts,
  UNREAD_ASK,
  type TabActivity,
} from "@/lib/activity-line";
import { useActivityLineStore } from "@/stores/activityLineStore";
import type { AttentionState } from "@/lib/attention-state";
import type { AuqMenu } from "@/lib/pty-auq";

const att = (kind: AttentionState["kind"], why?: AttentionState["why"]): AttentionState => ({ kind, why, ageMs: 1000, word: "x", label: "x", title: "x" });
const tool = (name: string, arg: string, at = 2000) => ({ id: `tu-${name}`, name, arg, at });
const act = { lastUserInputTs: 1000, backgroundAgents: 0 };

describe("activityLine: which line a state gets", () => {
  const facts: TabActivity = { tool: tool("Bash", "pnpm test --filter auth") };
  it("working: the current tool", () => {
    expect(activityLine(att("working"), act, facts)).toEqual({ tool: "Bash", text: "pnpm test --filter auth", textKind: "arg" });
  });
  it("working before this turn's first tool: thinking (the row keeps its height)", () => {
    expect(activityLine(att("working"), act, { tool: tool("Edit", "src/app.ts", 500) })).toEqual({ text: THINKING, textKind: "note" });
    expect(activityLine(att("working"), act, undefined)).toEqual({ text: THINKING, textKind: "note" });
  });
  it("compacting: one line", () => {
    expect(activityLine(att("working"), { ...act, compacting: true }, facts)).toBeNull();
  });
  it("a question: its text", () => {
    expect(activityLine(att("needs-you", "decision"), act, { ...facts, ask: { kind: "question", text: "Merge now?" } })).toEqual({ text: "Merge now?", textKind: "ask" });
  });
  it("a permission: Allow? and the tool", () => {
    const line = activityLine(att("needs-you", "decision"), act, { ask: { kind: "allow", tool: "Bash", arg: "git push origin main" } });
    expect(line).toEqual({ lead: "Allow?", tool: "Bash", text: "git push origin main", textKind: "arg" });
    expect(activityText(line!)).toBe("Allow? Bash git push origin main");
  });
  it("a decision with no words known: one line", () => {
    expect(activityLine(att("needs-you", "decision"), act, facts)).toBeNull();
  });
  it("your turn: a tick and the turn's last tool; none from an earlier turn", () => {
    expect(activityLine(att("needs-you", "your-turn"), act, { tool: tool("Edit", "docs/guide.md") })).toEqual({ lead: "✓", leadTone: "ok", tool: "Edit", text: "docs/guide.md", textKind: "arg" });
    expect(activityLine(att("needs-you", "your-turn"), act, { tool: tool("Edit", "docs/guide.md", 10) })).toBeNull();
  });
  describe("B573 (QA C28): his turn after a hook refused the last call", () => {
    afterEach(() => useActivityLineStore.getState().clearTab("t-alpha"));
    const store = () => useActivityLineStore.getState();
    const err = (id: string, content: string) => [{ type: "tool_result", tool_use_id: id, is_error: true, content }];
    const lineAfter = (t: ReturnType<typeof tool> & { rawName?: string }, content: unknown[]) => {
      store().setTool("t-alpha", t);
      store().setToolDone("t-alpha", toolResultFacts(content));
      return activityLine(att("needs-you", "your-turn"), act, store().byTab["t-alpha"]);
    };
    it("a hook's refusal of that tool: Blocked in the error tone; any other failure keeps the tick", () => {
      // the result record as Claude Code 2.1.329 wrote it (QA C28), names mocked
      const refused = err("tu-Bash", 'PreToolUse:Bash hook error: [node "/mock/alpha/.claude/hooks/block.js"]: Blocked by the hook');
      expect(lineAfter(tool("Bash", "echo forbidden"), refused)).toEqual({ lead: "Blocked", leadTone: "error", tool: "Bash", text: "echo forbidden", textKind: "arg" });
      // a grep's exit 1 is no refusal: the tick, no red
      expect(lineAfter({ ...tool("Bash", "grep -q x a.txt"), id: "tu-g" }, err("tu-g", "Exit code 1"))).toMatchObject({ lead: "✓", leadTone: "ok" });
      // an MCP tool's own "<Word>:<x> hook error" names another tool: not a refusal
      const mcp = { ...tool("commit", ""), id: "tu-m", rawName: "mcp__git__commit" };
      expect(lineAfter(mcp, err("tu-m", "Git:pre-commit hook error: lint failed"))).toMatchObject({ lead: "✓", leadTone: "ok" });
      // a hook refusing the MCP tool names its full name
      const mcp2 = { ...mcp, id: "tu-m2" };
      expect(lineAfter(mcp2, err("tu-m2", "PreToolUse:mcp__git__commit hook error: [guard] no"))).toMatchObject({ lead: "Blocked", leadTone: "error" });
    });
  });
  it("a subagent wait: the count and the last tool", () => {
    expect(activityLine(att("background"), { ...act, backgroundAgents: 2 }, { tool: tool("Agent", "trace the clock", 10) })).toEqual({ lead: "2 subagents ·", tool: "Agent", text: "trace the clock", textKind: "arg" });
    expect(activityLine(att("background"), { ...act, backgroundAgents: 1 }, undefined)).toEqual({ text: "1 subagent", textKind: "note" });
  });
  it("quiet, starting, ended, error, limit: one line", () => {
    for (const k of ["quiet", "starting", "ended", "error", "limit"] as const) expect(activityLine(att(k), act, facts)).toBeNull();
    expect(activityLine(undefined, act, facts)).toBeNull();
  });
});

describe("toolFromContent: the newest tool row of a record", () => {
  it("the last tool_use, a path relative to the session's folder", () => {
    const content = [
      { type: "text", text: "Checking." },
      { type: "tool_use", id: "a", name: "Read", input: { file_path: "C:/mock/alpha/src/a.ts" } },
      { type: "tool_use", id: "b", name: "Edit", input: { file_path: "C:\\mock\\alpha\\src\\app.ts" } },
    ];
    expect(toolFromContent(content, "C:/mock/alpha", 5)).toEqual({ id: "b", name: "Edit", arg: "src/app.ts", at: 5 });
  });
  it("a Bash command on one line; the question tool is skipped; an MCP tool by its last name", () => {
    expect(toolFromContent([{ type: "tool_use", id: "c", name: "Bash", input: { command: "pnpm test \\\n  --filter auth" } }], null, 1)?.arg).toBe("pnpm test \\ --filter auth");
    expect(toolFromContent([{ type: "tool_use", id: "q", name: "AskUserQuestion", input: {} }], null, 1)).toBeNull();
    expect(toolFromContent([{ type: "tool_use", id: "m", name: "mcp__agent-mail__send", input: { to: "beta" } }], null, 1)?.name).toBe("send");
  });
  it("no tool, no content: null", () => {
    expect(toolFromContent([{ type: "text", text: "hi" }], null, 1)).toBeNull();
    expect(toolFromContent(undefined, null, 1)).toBeNull();
  });
});

describe("the words' bounds (the row ends them with a CSS ellipsis)", () => {
  it("oneLine folds blanks and caps the length", () => {
    expect(oneLine("a\n\n  b\tc")).toBe("a b c");
    const long = oneLine("x".repeat(5000));
    expect(long.length).toBe(ARG_MAX);
    expect(long.endsWith("…")).toBe(true);
  });
  it("relativeToCwd: only under the folder, case and slashes aside", () => {
    expect(relativeToCwd("/mock/alpha/src/x.ts", "/mock/alpha/")).toBe("src/x.ts");
    expect(relativeToCwd("c:/Mock/Alpha/src/x.ts", "C:\\mock\\alpha")).toBe("src/x.ts");
    expect(relativeToCwd("/mock/alphabet/x.ts", "/mock/alpha")).toBe("/mock/alphabet/x.ts");
    expect(relativeToCwd("/mock/alpha/x.ts", null)).toBe("/mock/alpha/x.ts");
  });
});

describe("askFromMenu: what the card asks", () => {
  const menu = (m: Partial<AuqMenu>): AuqMenu => ({ header: "", options: [], tabTitles: null, multiSelect: false, ...m });
  it("a question: its text, one line", () => {
    expect(askFromMenu(menu({ header: "Merge into main now,\nor keep the branch?" }))).toEqual({ kind: "question", text: "Merge into main now, or keep the branch?" });
  });
  it("a permission: the tool's short name and the command", () => {
    const m = menu({ header: "Do you want to proceed?", source: "permission", permission: { tool: "Bash command", agent: null, command: "git push\norigin main", description: null, reason: null } });
    expect(askFromMenu(m)).toEqual({ kind: "allow", tool: "Bash", arg: "git push origin main" });
  });
  it("an unreadable prompt (B440): answer in the terminal", () => {
    expect(askFromMenu(menu({ source: "unreadable", header: "?" }))).toEqual({ kind: "question", text: UNREAD_ASK });
    expect(askFromMenu(null, true)).toEqual({ kind: "question", text: UNREAD_ASK });
  });
  it("no menu: nothing", () => {
    expect(askFromMenu(null)).toBeNull();
    expect(askFromMenu(menu({ header: "  " }))).toBeNull();
  });
  it("sameAsk compares the words", () => {
    expect(sameAsk(null, undefined)).toBe(true);
    expect(sameAsk({ kind: "question", text: "a" }, { kind: "question", text: "a" })).toBe(true);
    expect(sameAsk({ kind: "question", text: "a" }, { kind: "allow", tool: "a", arg: "" })).toBe(false);
    expect(sameAsk({ kind: "allow", tool: "Bash", arg: "x" }, { kind: "allow", tool: "Bash", arg: "y" })).toBe(false);
  });
});

describe("B437 review: the turn's start, secrets, MCP input", () => {
  it("a turn begun by another agent's message hides the previous turn's tool (his send never came)", () => {
    // the previous turn ran Edit at 2000; another agent's message started a new turn at 3000
    const msg = "<cross-session-message from=\"beta\">Please rebase.</cross-session-message>";
    expect(startsTurn(msg)).toBe(true);
    const facts: TabActivity = { tool: tool("Edit", "src/app.ts", 2000), turnFrom: 3000 };
    const noSend = { lastUserInputTs: 0, backgroundAgents: 0 };
    expect(activityLine(att("working"), noSend, facts)).toEqual({ text: THINKING, textKind: "note" });
    expect(activityLine(att("needs-you", "your-turn"), noSend, facts)).toBeNull();
    // this turn's own tool shows
    expect(activityLine(att("working"), noSend, { ...facts, tool: tool("Bash", "git rebase main", 3500) })).toEqual({ tool: "Bash", text: "git rebase main", textKind: "arg" });
  });
  it("startsTurn: text of any origin starts a turn, tool results do not", () => {
    expect(startsTurn([{ type: "text", text: "<task-notification>done</task-notification>" }])).toBe(true);
    expect(startsTurn([{ type: "tool_result", tool_use_id: "a", content: "ok" }])).toBe(false);
    expect(startsTurn([{ type: "tool_result", tool_use_id: "a", content: "ok" }, { type: "text", text: "x" }])).toBe(false);
    expect(startsTurn("  ")).toBe(false);
    expect(startsTurn(undefined)).toBe(false);
  });
  it("a NAME=value whose name holds a secret shows NAME=…", () => {
    expect(maskSecrets("API_KEY=sk-abc123 pnpm deploy")).toBe("API_KEY=… pnpm deploy");
    expect(maskSecrets("curl --token='a b c' -d x")).toBe("curl --token=… -d x");
    expect(maskSecrets("DB_PASSWORD=\"hunter 2\" GITHUB_TOKEN=ghp_x node s.js")).toBe("DB_PASSWORD=… GITHUB_TOKEN=… node s.js");
    expect(maskSecrets("FOO=bar NODE_ENV=production")).toBe("FOO=bar NODE_ENV=production");
    expect(toolFromContent([{ type: "tool_use", id: "s", name: "Bash", input: { command: "AWS_SECRET_ACCESS_KEY=abc aws s3 ls" } }], null, 1)?.arg).toBe("AWS_SECRET_ACCESS_KEY=… aws s3 ls");
  });
  it("an MCP tool reads by its name only (no first-string fallback)", () => {
    expect(toolFromContent([{ type: "tool_use", id: "m", name: "mcp__agent-mail__send", input: { to: "beta", body: "private words" } }], null, 1)).toEqual({ id: "m", name: "send", rawName: "mcp__agent-mail__send", arg: "", at: 1 });
  });
});
