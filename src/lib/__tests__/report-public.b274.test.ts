// B274 (c): the public issue's body is the report built WITHOUT the conversation - never cut out of
// the text afterwards, so a reply holding a heading-like line cannot end the cut early.
import { describe, it, expect } from "vitest";
import { buildReportMarkdown, publicIssueMarkdown, CONVERSATION_LEFT_OUT, type ReportContext } from "@/lib/report";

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
    expect(md).toContain("a log line");
  });

  it("the local report file keeps both", () => {
    const md = buildReportMarkdown(ctx);
    expect(md).toContain("## Last user message");
    expect(md).toContain("my private question");
    expect(md).toContain("still the reply's private text");
    expect(md).not.toContain(CONVERSATION_LEFT_OUT);
  });
});
