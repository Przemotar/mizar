// B742 (report 2026-11-27-1944): a report filed from the freeze notice says what froze by itself -
// how long, when, what ran, the app's calls slow during it - and needs no words.

import { describe, it, expect } from "vitest";
import { slowCallsDuring, type ViewStall } from "@/lib/view-health-rules";
import { buildReportMarkdown, type ReportContext } from "@/lib/report";

const at = Date.parse("2026-11-27T18:45:20.600Z");
const stall: ViewStall = { ms: 10_000, at, doing: "TimerHandler:setTimeout index.js" };
const rec = (startIso: string, ms: number, cmd = "git_status_dir") => JSON.stringify({ at: startIso, cmd, k: "ipc-slow", ms, t: "x" });

describe("B742: the slow calls of a freeze", () => {
  it("keeps the calls that overlap the freeze, grouped by command, the longest first", () => {
    const flight = [
      rec("2026-11-27T18:45:06.366Z", 9689),
      rec("2026-11-27T18:45:12.464Z", 5795),
      rec("2026-11-27T18:45:20.354Z", 12938),
      rec("2026-11-27T18:45:15.000Z", 900, "list_background_sessions"),
      rec("2026-11-27T18:44:00.000Z", 3000), // ended before the freeze began
      rec("2026-11-27T18:45:30.000Z", 3000), // started after it ended
      '{"k":"proc","t":"x"}',
      "not json",
    ];
    expect(slowCallsDuring(stall, flight)).toEqual([
      { cmd: "git_status_dir", n: 3, maxMs: 12938 },
      { cmd: "list_background_sessions", n: 1, maxMs: 900 },
    ]);
  });

  it("returns nothing without a flight recorder", () => {
    expect(slowCallsDuring(stall, [])).toEqual([]);
  });
});

describe("B742: the report says the freeze", () => {
  const ctx: ReportContext = {
    words: "",
    createdAt: new Date(at + 5000),
    version: "0.2.0",
    agentId: null,
    projectDir: null,
    sessionId: null,
    transcriptPath: null,
    transcriptNote: "the pane has no session",
    model: null,
    effort: null,
    ptyHost: null,
    pane: null,
    lastUser: null,
    lastAssistant: null,
    screenshotError: null,
    freeze: { ...stall, slowCalls: [{ cmd: "git_status_dir", n: 3, maxMs: 12938 }] },
  };

  it("has a tagged freeze section with its length, what ran and the slow calls", () => {
    const md = buildReportMarkdown(ctx);
    expect(md).toContain("# Launcher report: freeze");
    expect(md).toContain("(no words: filed from the freeze notice; the freeze is below)");
    expect(md).toContain("## Freeze (attached automatically)");
    expect(md).toContain("- Tag: `freeze`");
    expect(md).toContain("froze for 10.0 s");
    expect(md).toContain("Running at the time: TimerHandler:setTimeout index.js");
    expect(md).toContain("git_status_dir: 3 slow calls, the longest 12.9 s");
  });

  it("says so when no slow call was recorded", () => {
    // B751: through the report itself (freezeSection is not exported for a test)
    const md = buildReportMarkdown({ ...ctx, freeze: { ...stall, doing: null, slowCalls: [] } });
    expect(md.slice(md.indexOf("## Freeze"))).toMatch(/unknown.*\n.*No slow app call was recorded/);
  });

  it("a report not about a freeze has no freeze section", () => {
    expect(buildReportMarkdown({ ...ctx, freeze: null, words: "x" })).not.toContain("## Freeze");
  });
});
