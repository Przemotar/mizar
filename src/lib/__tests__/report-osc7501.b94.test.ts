// B94 stage 1: the report's Pane state carries the last OSC 7501 state Claude Code sent the pane.

import { describe, expect, it } from "vitest";
import { buildReportMarkdown, publicIssueMarkdown, type ReportContext, type ReportPaneState } from "@/lib/report";
import { parseOsc7501, type ProgramStatus } from "@/lib/osc7501";

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const status = (data: string): ProgramStatus => {
  const p = parseOsc7501(data);
  if (p?.type !== "state") throw new Error(data);
  return p.status;
};

const pane = (over: Partial<ReportPaneState> = {}): ReportPaneState => ({
  label: "alpha",
  status: "ready",
  activity: "waiting",
  awaitingUser: true,
  solo: false,
  minimized: false,
  sidePanels: [],
  rect: null,
  window: null,
  ...over,
});

const ctx = (p: ReportPaneState): ReportContext => ({
  words: "Card did not show",
  createdAt: new Date(2026, 9, 26, 12, 0, 12),
  version: "0.1.76",
  agentId: "alpha",
  projectDir: "/mock/alpha",
  sessionId: "s-1",
  transcriptPath: null,
  transcriptNote: null,
  model: null,
  effort: null,
  ptyHost: "direct",
  pane: p,
  lastUser: null,
  lastAssistant: null,
  screenshotError: null,
});

const paneSection = (md: string) => md.slice(md.indexOf("## Pane state"), md.indexOf("\n## ", md.indexOf("## Pane state") + 1));

describe("B94 report: Claude Code state (OSC 7501)", () => {
  it("one line with the state, its kind and message, and how long ago", () => {
    const at = new Date(2026, 9, 26, 12, 0, 0).getTime();
    const st = status(`state=blocked:app=claude-code:kind=permission:msg=${b64("approve Bash: echo probe > probe-note.txt")}`);
    const md = buildReportMarkdown(ctx(pane({ programStatus: { status: st, at, replayed: false } })));
    expect(paneSection(md)).toContain(
      "- Claude Code state (OSC 7501): blocked (permission: approve Bash: echo probe > probe-note.txt) 12 s ago",
    );
  });

  it("says none received when the pane got no state", () => {
    expect(paneSection(buildReportMarkdown(ctx(pane({ programStatus: null }))))).toContain(
      "- Claude Code state (OSC 7501): none received",
    );
  });

  it("on a path that never answers the query it says so instead of none received", () => {
    const win = { ...ctx(pane({ programStatus: null })), ptyHost: "host", windows: true };
    expect(paneSection(buildReportMarkdown(win))).toContain(
      "- Claude Code state (OSC 7501): not asked on this path (Windows; B94 stage 1 answers on the Mac/Linux direct path only)",
    );
    const tmux = { ...ctx(pane({ programStatus: null })), ptyHost: "tmux" };
    expect(paneSection(buildReportMarkdown(tmux))).toContain("not asked on this path (tmux;");
  });

  it("is left out when the state was not looked up (an older caller)", () => {
    expect(buildReportMarkdown(ctx(pane()))).not.toContain("OSC 7501");
  });

  it("the public issue keeps the state and kind but not the message (it quotes the conversation)", () => {
    const st = status(`state=blocked:app=claude-code:kind=question:msg=${b64("answer: Which fruit? (Apple · Pear)")}`);
    const at = new Date(2026, 9, 26, 12, 0, 0).getTime();
    const md = publicIssueMarkdown(ctx(pane({ programStatus: { status: st, at, replayed: false } })));
    expect(paneSection(md)).toContain("- Claude Code state (OSC 7501): blocked (question) 12 s ago");
    expect(md).not.toContain("Which fruit");
  });

  it("redacts a credential the message quotes", () => {
    const st = status(`state=blocked:kind=permission:msg=${b64("approve Bash: curl -H 'Authorization: Bearer abc.def'")}`);
    const md = buildReportMarkdown(ctx(pane({ programStatus: { status: st, at: Date.now(), replayed: false } })));
    expect(md).not.toContain("abc.def");
  });
});
