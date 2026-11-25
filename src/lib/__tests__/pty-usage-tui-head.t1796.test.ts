// T1796 part 1 — the `/usage` report is taller than the 50-row parser buffer, so its HEAD (the tab
// row and what follows it) was gone before the pane read the screen: the parser terminal had
// `scrollback: 0`. It keeps a scrollback now, and `usageReportLines` hands the usage parser the
// report from its LAST tab row down (older frames above it are ignored), the viewport alone when
// no tab row survives.
//
// The viewport is the captured 2.1.278 bottom (`tui-fixtures/usage-tui.txt`) with its period line
// scrolled off. The HEAD above it is SYNTHESISED from the rows T1794 names as scrolled out (the tab
// row, the period line, a per-session table): the real head of a 2.1.278 report has not been
// captured, so this pins the plumbing, not Claude Code's exact head layout.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseUsageTui, usageReportLines } from "../pty-usage-tui";

const HERE = dirname(fileURLToPath(import.meta.url));
const text = readFileSync(join(HERE, "..", "tui-fixtures", "usage-tui.txt"), "utf8").split(/\r?\n/);
const USAGE = text.slice(text.findIndex((l) => l.trim() === "---") + 1);
// The captured bottom, minus the two period rows that scrolled off with the head.
const VIEWPORT = USAGE.slice(2);

const HEAD = [
  "  Settings  Status  Config  Usage  Stats",
  "",
  "  Last 7d · these are independent characteristics of your usage, not a",
  "  breakdown",
  "",
  "  Sessions                % of usage",
  "  demo-session-a                 55%",
  "  demo-session-b                 20%",
  "",
];
const STALE = ["  Settings  Status  Config  Usage  Stats", "", "  Last 24h · an OLDER frame of the report", ""];

describe("T1796 the usage card reads the head that scrolled out", () => {
  it("the viewport alone is partial (the pre-fix state)", () => {
    const s = parseUsageTui(VIEWPORT)!;
    expect(s.period).toBeNull();
    expect(s.partial).toBe(true);
  });

  it("scrollback + viewport: the head lines reach the card", () => {
    const all = [...STALE, "conversation text", ...HEAD, ...VIEWPORT];
    const s = parseUsageTui(usageReportLines(all, STALE.length + 1 + HEAD.length))!;
    expect(s.period).toBe("7d");
    expect(s.partial).toBe(false);
    expect(s.tables.map((t) => t.title)).toEqual(["Sessions", "Skills", "Subagents", "MCP servers"]);
    expect(s.tables[0]!.rows).toEqual([
      { label: "demo-session-a", value: "55%" },
      { label: "demo-session-b", value: "20%" },
    ]);
  });

  it("no tab row in the scrollback -> the viewport only, nothing older is claimed", () => {
    const all = ["  Last 24h · stale text from an earlier screen", ...VIEWPORT];
    expect(usageReportLines(all, 1)).toEqual(VIEWPORT);
  });
});
