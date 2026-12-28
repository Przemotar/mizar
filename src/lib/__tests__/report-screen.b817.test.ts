// B817 (B816's report 2026-12-03-1637: a gap under the spinner that a screenshot could not explain):
// a report carries Claude Code's own screen - the rows of the pane's hidden terminal - and the
// spinner row's heights, so a row Claude Code drew can be told from one Mizar made.
// FAILS BEFORE: the report had neither.
import { describe, expect, it } from "vitest";
import { buildReportMarkdown, publicIssueMarkdown, type ReportContext, type ReportPaneState } from "@/lib/report";

const pane = (over: Partial<ReportPaneState> = {}): ReportPaneState => ({
  label: "alpha",
  status: "ready",
  activity: "busy",
  awaitingUser: false,
  solo: false,
  minimized: false,
  sidePanels: [],
  rect: null,
  window: null,
  ...over,
});

const ctx = (p: ReportPaneState | null): ReportContext => ({
  words: "why the gap",
  createdAt: new Date(2026, 11, 3, 16, 37, 0),
  version: "0.2.0",
  agentId: "alpha",
  projectDir: "/mock/alpha",
  sessionId: "s-1",
  transcriptPath: null,
  transcriptNote: null,
  model: null,
  effort: null,
  ptyHost: "host",
  pane: p,
  lastUser: null,
  lastAssistant: null,
  screenshotError: null,
});

const SCREEN = ["● Running 1 shell command…   ", "  ⎿  $ npm test", "", "✻ Inferring… (22m 12s · ↓ 45.8k tokens)", "  token=abc123", "", "", ""];

describe("B817 - Claude Code's screen and the spinner's heights in a report", () => {
  it("the report file carries the screen's rows, trimmed and redacted", () => {
    const md = buildReportMarkdown(ctx(pane({ screen: SCREEN })));
    expect(md).toContain("## Claude Code's screen (the pane's hidden terminal)");
    expect(md).toContain("✻ Inferring… (22m 12s · ↓ 45.8k tokens)");
    expect(md).toContain("● Running 1 shell command…\n");
    expect(md).toContain("token=[redacted]");
    expect(md).not.toContain("abc123");
    expect(md).toContain("the last 5 rows");
  });

  it("the public issue leaves the screen out (it quotes the conversation)", () => {
    expect(publicIssueMarkdown(ctx(pane({ screen: SCREEN })))).not.toContain("Claude Code's screen");
  });

  it("says when there was no buffer or the screen was blank; an older context adds no section", () => {
    expect(buildReportMarkdown(ctx(pane({ screen: null })))).toContain("(no terminal buffer for this pane)");
    expect(buildReportMarkdown(ctx(pane({ screen: ["", "  "] })))).toContain("(the screen was blank)");
    expect(buildReportMarkdown(ctx(pane()))).not.toContain("Claude Code's screen");
  });

  it("keeps the last 60 rows only", () => {
    const many = Array.from({ length: 70 }, (_, i) => `row ${i}`);
    const md = buildReportMarkdown(ctx(pane({ screen: many })));
    expect(md).toContain("the last 60 rows");
    expect(md).toContain("row 69");
    expect(md).toContain("row 10\n");
    expect(md).not.toContain("row 9\n");
  });

});
