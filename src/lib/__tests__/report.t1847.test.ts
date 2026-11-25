import { describe, expect, it } from "vitest";
import type { RenderedMessage } from "@/lib/claude-session";
import {
  SCREENSHOT_MARKER,
  buildReportMarkdown,
  lastTurnTexts,
  reportSlug,
  reportStem,
  trimForReport,
  type ReportContext,
} from "@/lib/report";

const msg = (role: RenderedMessage["role"], text: string, extra: Partial<RenderedMessage> = {}): RenderedMessage => ({
  id: `${role}-${text}`,
  role,
  contentBlocks: [{ type: "text", text }],
  timestamp: 0,
  finalized: true,
  ...extra,
});

const ctx = (over: Partial<ReportContext> = {}): ReportContext => ({
  words: "The send button does nothing",
  createdAt: new Date(2026, 8, 23, 17, 5, 0),
  version: "0.1.0",
  agentId: "alpha",
  projectDir: "/work/alpha",
  sessionId: "abc-123",
  transcriptPath: "/home/u/.claude/projects/x/abc-123.jsonl",
  transcriptNote: null,
  model: "opus",
  effort: "high",
  ptyHost: "direct",
  pane: {
    label: "alpha",
    status: "ready",
    activity: "ready",
    awaitingUser: true,
    solo: false,
    minimized: false,
    sidePanels: ["trace"],
    rect: { x: 10, y: 20, width: 600, height: 400 },
    window: { width: 1440, height: 900 },
  },
  lastUser: "fix it",
  lastAssistant: "done",
  screenshotError: null,
  ...over,
});

describe("T1847 report naming", () => {
  it("builds <YYYY-MM-DD-HHMM>-<slug> in local time", () => {
    expect(reportStem(new Date(2026, 8, 23, 7, 5), "Send button: nothing!")).toBe("2026-09-23-0705-send-button-nothing");
  });

  it("slugs to ASCII, keeps l-with-stroke as l, caps words and length, falls back", () => {
    expect(reportSlug("Za\u017c\u00f3\u0142\u0107 g\u0119\u015bl\u0105 ja\u017a\u0144")).toBe("zazolc-gesla-jazn");
    expect(reportSlug("one two three four five six seven")).toBe("one-two-three-four-five-six");
    expect(reportSlug("a".repeat(60))).toBe("report");
    expect(reportSlug("   ...  ")).toBe("report");
  });
});

describe("T1847 report body", () => {
  it("keeps the user's words verbatim and lists the context", () => {
    const md = buildReportMarkdown(ctx({ words: "Line one\n  indented *raw* line" }));
    expect(md).toContain("## What the user reports\n\nLine one\n  indented *raw* line\n");
    expect(md).toContain("- Launcher version: 0.1.0");
    expect(md).toContain("- Agent: `alpha`");
    expect(md).toContain("- Session id: `abc-123`");
    expect(md).toContain("- Transcript: `/home/u/.claude/projects/x/abc-123.jsonl`");
    expect(md).toContain("- Model: opus / effort: high");
    expect(md).toContain("- PTY host: direct");
    expect(md).toContain("- Status: ready / activity: ready / waiting for the user");
    expect(md).toContain("- Pane on screen (CSS px): 10,20 600x400 of a 1440x900 window");
    expect(md).toContain("```text\nfix it\n```");
    expect(md).toContain(SCREENSHOT_MARKER);
  });

  it("says unknown / none instead of printing blanks", () => {
    const md = buildReportMarkdown(
      ctx({ version: null, sessionId: null, transcriptPath: null, transcriptNote: "the pane has no session", model: null, lastUser: null }),
    );
    expect(md).toContain("- Launcher version: unknown");
    expect(md).toContain("- Session id: unknown");
    expect(md).toContain("- Transcript: none (the pane has no session)");
    expect(md).toContain("- Model: unknown / effort: high");
    expect(md).toContain("## Last user message\n\n(none)");
  });

  it("records a failed capture", () => {
    expect(buildReportMarkdown(ctx({ screenshotError: "timed out" }))).toContain("Capture failed: timed out");
  });

  it("trims long turns and says how long they were", () => {
    const out = trimForReport("x".repeat(3000), 100);
    expect(out.startsWith("x".repeat(100))).toBe(true);
    expect(out).toContain("[... trimmed: 3000 characters in total]");
    expect(trimForReport("  short  ")).toBe("short");
  });
});

describe("T1847 last turn", () => {
  it("takes the last TYPED user message and the last assistant text", () => {
    const messages = [
      msg("user", "first ask"),
      msg("assistant", "first answer"),
      msg("user", "the real ask"),
      msg("assistant", "the reply"),
      msg("assistant", "", { contentBlocks: [{ type: "thinking", thinking: "hmm" }] }),
      msg("user", "task notification", { originLabel: "task notification" }),
    ];
    expect(lastTurnTexts(messages)).toEqual({ lastUser: "the real ask", lastAssistant: "the reply" });
  });

  it("is null on an empty conversation", () => {
    expect(lastTurnTexts([])).toEqual({ lastUser: null, lastAssistant: null });
  });
});
