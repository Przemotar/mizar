// B274 (c): the public issue's body is the report built WITHOUT the conversation - never cut out of
// the text afterwards, so a reply holding a heading-like line cannot end the cut early.
import { describe, it, expect } from "vitest";
import { buildReportMarkdown, publicIssueMarkdown, CONVERSATION_LEFT_OUT, LOCAL_ONLY_LEFT_OUT, type ReportContext } from "@/lib/report";

const ctx: ReportContext = {
  words: "The pane froze",
  createdAt: new Date("2026-10-22T10:00:00Z"),
  version: "0.2.0",
  agentId: "alpha",
  projectDir: "/opt/work/alpha",
  sessionId: "s1",
  transcriptPath: null,
  transcriptNote: null,
  model: "opus",
  effort: "high",
  ptyHost: "host",
  pane: null,
  lastUser: "my private question",
  lastAssistant: "a reply\n## App log\nstill the reply's private text",
  screenshotError: null,
  ownImage: false,
  logPath: "/opt/logs/app.log",
  logTail: ["a log line"],
};

describe("B274 (c) publicIssueMarkdown", () => {
  it("has no last message or reply, says why, and keeps the rest", () => {
    const md = publicIssueMarkdown(ctx);
    expect(md).not.toMatch(/Last user message|Last assistant reply|private/);
    expect(md).toContain(CONVERSATION_LEFT_OUT);
    expect(md).toContain("The pane froze");
    expect(md).toContain("## App log");
  });

  it("SEC C: no app-log tail, session title, project or path in the public issue; the file keeps them", () => {
    const withPane: ReportContext = {
      ...ctx,
      transcriptPath: "/opt/work/alpha/t.jsonl",
      logTail: ["B425: an interactive screen no reader recognised; the last rows: secret code row"],
      pane: { label: "Fix the payroll export", status: "ready", activity: null, awaitingUser: false, solo: false, minimized: false, sidePanels: [], rect: null, window: null } as unknown as ReportContext["pane"],
    };
    const pub = publicIssueMarkdown(withPane);
    for (const leak of ["secret code row", "Fix the payroll export", "/opt/work/alpha", "alpha", "/opt/logs/app.log", "t.jsonl"]) {
      expect(pub, leak).not.toContain(leak);
    }
    expect(pub).toContain(LOCAL_ONLY_LEFT_OUT);
    expect(pub).toContain("Session id: `s1`");
    const file = buildReportMarkdown(withPane);
    for (const kept of ["secret code row", "Fix the payroll export", "/opt/work/alpha", "/opt/logs/app.log", "/opt/work/alpha/t.jsonl"]) {
      expect(file, kept).toContain(kept);
    }
  });

  it("the local report file keeps both", () => {
    const md = buildReportMarkdown(ctx);
    expect(md).toContain("## Last user message");
    expect(md).toContain("my private question");
    expect(md).toContain("still the reply's private text");
    expect(md).not.toContain(CONVERSATION_LEFT_OUT);
  });
});
