// T1794 (s847 batch-8) — the `/usage` + `/cost` parser, against the screens Claude Code drew.
//
// Both fixtures are CAPTURES from the audit instance on CC 2.1.278 (hidden parser buffer, 200x50),
// and the `/cost` one is the point of the pair: the two commands open ONE screen, so the launcher
// owes them ONE card. The null cases are the other half — the `Esc to cancel` hint also ends
// Claude Code's permission prompt, and a parser that claimed that prompt as a usage report would
// have replaced the prompt card with this one.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseUsageTui, usageDayPlan, usageWeekPlan, usageBackPlan, usageRetryPlan } from "../pty-usage-tui";
import { parseAuqMenu } from "../pty-auq";
import { parsePluginTui } from "../pty-plugin-tui";

const HERE = dirname(fileURLToPath(import.meta.url));
function fixture(name: string): string[] {
  const text = readFileSync(join(HERE, "..", "tui-fixtures", name), "utf8").split(/\r?\n/);
  return text.slice(text.findIndex((l) => l.trim() === "---") + 1);
}
const USAGE = fixture("usage-tui.txt");
const COST = fixture("cost-tui.txt");
const PERMISSION = fixture("permission-prompt.txt");
const RATE_LIMITED_303 = fixture("usage-tui-ratelimited-2.1.303.txt");
const FULL_308 = fixture("usage-tui-full-2.1.308.txt");
const WRAPPED_309 = fixture("usage-tui-wrapped-row-2.1.309.txt");

describe("parseUsageTui — the captured /usage screen (CC 2.1.278)", () => {
  it("recognises the screen", () => {
    expect(parseUsageTui(USAGE), "the captured /usage report is no longer recognised").not.toBeNull();
  });

  it("reads the insight rows with their explanations, indexed densely", () => {
    const s = parseUsageTui(USAGE)!;
    expect(s.insights.map((i) => i.index)).toEqual([1, 2, 3, 4]);
    expect(s.insights[0]!.headline).toBe("90% of your usage was at >150k context");
    expect(s.insights[0]!.detail).toContain("Longer sessions are more expensive");
    expect(s.insights[3]!.headline).toContain("worker-one");
  });

  it("reads the three percentage tables as tables, not as prose", () => {
    const s = parseUsageTui(USAGE)!;
    expect(s.tables.map((t) => t.title)).toEqual(["Skills", "Subagents", "MCP servers"]);
    expect(s.tables[1]!.rows).toEqual([
      { label: "worker-one", value: "40%" },
      { label: "worker-one-high", value: "1%" },
      { label: "worker-ui", value: "1%" },
    ]);
  });

  it("says the report is PARTIAL when its head scrolled out of the 50-row buffer", () => {
    const s = parseUsageTui(USAGE)!;
    // The capture starts on the period line's own text, so the period IS readable here…
    expect(s.period).toBe("24h");
    expect(s.partial).toBe(false);
    // …and when it is not, the card is told so instead of implying it read the whole report.
    const headless = parseUsageTui(USAGE.filter((l) => !/^\s*Last\s/.test(l)))!;
    expect(headless.partial).toBe(true);
    expect(headless.period).toBeNull();
  });

  it("carries the credits line verbatim", () => {
    expect(parseUsageTui(USAGE)!.credits).toBe("Usage credits are off · /usage-credits to turn them on");
  });
});

// B250 B3 (QA run 2026-10-19, CC 2.1.303): /usage and /cost printed the "opens as a card" promise and
// no card followed - the parser required `d to day · w to week`, which 2.1.303 does not draw while
// the per-model breakdown scans or is rate-limited.
describe("parseUsageTui — the 2.1.303 report with the breakdown unavailable", () => {
  it("recognises the screen without a period switch", () => {
    expect(parseUsageTui(RATE_LIMITED_303), "the 2.1.303 rate-limited /usage report is not recognised").not.toBeNull();
  });

  it("reads both limit bars with their reset lines", () => {
    const s = parseUsageTui(RATE_LIMITED_303)!;
    expect(s.limits).toEqual([
      { label: "Current session", used: "34%", resets: "Resets 3:10pm (Etc/UTC)" },
      { label: "Current week (all models)", used: "50%", resets: "Resets Oct 24, 11pm (Etc/UTC)" },
    ]);
  });

  it("carries Claude Code's own scanning / unavailable lines and offers r (retry), not d / w", () => {
    const s = parseUsageTui(RATE_LIMITED_303)!;
    expect(s.notes).toEqual([
      "Scanning local sessions…",
      "Per-model breakdown unavailable (rate limited — try again in a moment)",
    ]);
    expect(s.retry).toBe(true);
    expect(s.periodSwitch).toBe(false);
    expect(usageRetryPlan()).toEqual([{ keys: "r", delayMs: 0 }]);
  });

  it("reads the Session block and is not partial (its tab row was read)", () => {
    const s = parseUsageTui(RATE_LIMITED_303)!;
    expect(s.stats[0]).toEqual({ label: "Total cost", value: "$0.0000" });
    expect(s.stats.map((r) => r.label)).toContain("Total duration (wall)");
    expect(s.partial).toBe(false);
    expect(s.insights).toEqual([]);
    expect(s.tables).toEqual([]);
  });

  it("still needs the tab row: limit bars and Esc alone are not the report", () => {
    const noTabs = RATE_LIMITED_303.filter((l) => !/Settings\s+Status/.test(l));
    expect(parseUsageTui(noTabs)).toBeNull();
  });
});

// B278 P2 (2026-10-22): the full 2.1.308 report (with "What's contributing...") is taller than the
// 49-row screen; `Esc to cancel` falls below the fold and the card never came for /cost.
describe("parseUsageTui — the full 2.1.308 report, its Esc hint below the screen", () => {
  it("recognises the screen from its tab row and limit bars, without the Esc hint", () => {
    expect(FULL_308.some((l) => /Esc to cancel/.test(l)), "the capture has no Esc hint").toBe(false);
    expect(parseUsageTui(FULL_308), "the full 2.1.308 report is not recognised").not.toBeNull();
  });

  it("reads its limit bars, period, tables and the period switch", () => {
    const s = parseUsageTui(FULL_308)!;
    expect(s.limits.map((l) => [l.label, l.used])).toEqual([
      ["Current session", "8%"],
      ["Current week (all models)", "7%"],
    ]);
    expect(s.period).toBe("24h");
    expect(s.tables.map((t) => t.title)).toEqual(["Skills", "Subagents", "Plugins", "MCP servers"]);
    expect(s.periodSwitch).toBe(true);
  });

  it("B280: reads the 'What's contributing' recommendation rows as insights (share + advice), with their heading", () => {
    const s = parseUsageTui(FULL_308)!;
    expect(s.insights.map((i) => i.headline)).toEqual([
      '89% Give "general-purpose" subagents a cheaper model',
      "82% Start fresh when you switch tasks · run /clear",
      "51% Run fewer sessions at once · up to 9 at once",
      '19% Review the "alpha" plugin',
      "17% Stop sessions you no longer need · some ran 8 hours or more",
    ]);
    expect(s.insights.map((i) => i.index)).toEqual([1, 2, 3, 4, 5]);
    expect(s.insights.every((i) => i.detail === undefined), "a table or a heading glued onto a row").toBe(true);
    expect(s.insightsTitle).toBe("What's contributing to your limits usage?");
    expect(s.insightsNote).toBe("Approximate · sessions on this machine only");
    // the tables and the bars are read as before
    expect(s.tables[1]!.rows[0]).toEqual({ label: "general-purpose", value: "27%" });
    expect(s.limits).toHaveLength(2);
  });

  it("B280 review: an unrecognised line at the rows' own indent is not glued onto the last row", () => {
    const at = FULL_308.findIndex((l) => /17%\s+Stop sessions/.test(l));
    const withLine = [...FULL_308.slice(0, at + 1), "   Shares are estimates", ...FULL_308.slice(at + 1)];
    expect(parseUsageTui(withLine)!.insights[4]!.detail).toBeUndefined();
    // a line indented deeper than the row is still its explanation
    const deeper = [...FULL_308.slice(0, at + 1), "    left running overnight", ...FULL_308.slice(at + 1)];
    expect(parseUsageTui(deeper)!.insights[4]!.detail).toBe("left running overnight");
  });

  it("B280: a 0% bar row (one space) is never taken for a recommendation", () => {
    const zero = FULL_308.map((l) => l.replace(/^(\s+)████\s+8% used$/, "$1                                                   0% used"));
    const s = parseUsageTui(zero)!;
    expect(s.limits[0]).toMatchObject({ label: "Current session", used: "0%" });
    expect(s.insights).toHaveLength(5);
  });

  it("says the report is PARTIAL with its bottom cut (no Esc hint, the scroll arrow on the last row)", () => {
    const s = parseUsageTui(FULL_308)!;
    expect(s.partial).toBe(true);
    expect(s.bottomCut).toBe(true);
    expect(s.topCut, "the tab row was read: the top is not cut").toBe(false);
    // The short report ends with its Esc hint: nothing is cut there.
    expect(parseUsageTui(RATE_LIMITED_303)!.bottomCut).toBe(false);
  });

  it("is null on the same screen QUOTED in the conversation, with the composer under it", () => {
    const rule = "─".repeat(120);
    const quoted = [...FULL_308, "", rule, "❯ ", rule, "  ? for shortcuts"];
    expect(parseUsageTui(quoted), "a quoted /usage screen was taken for the report").toBeNull();
  });

  it("a quoted /usage screen never hides a permission prompt drawn under it", () => {
    const lines = [...FULL_308, "", ...PERMISSION];
    expect(parseUsageTui(lines)).toBeNull();
    expect(parseAuqMenu(lines), "the prompt still belongs to the menu parser").not.toBeNull();
  });

  it("a short report (still scanning, Esc hint on screen) still parses", () => {
    expect(parseUsageTui(RATE_LIMITED_303)).not.toBeNull();
  });

  it("without the Esc hint the tab row is still required: the period switch alone is not the report", () => {
    expect(parseUsageTui(FULL_308.filter((l) => !/Settings\s+Status/.test(l)))).toBeNull();
  });
});

describe("/cost is the SAME screen — one parser, one card", () => {
  it("parses the /cost capture through the same parser", () => {
    const s = parseUsageTui(COST);
    expect(s, "/cost no longer draws the /usage report").not.toBeNull();
    expect(s!.tables.map((t) => t.title)).toEqual(["Skills", "Subagents", "MCP servers"]);
    expect(s!.insights.length).toBeGreaterThanOrEqual(4);
  });
});

describe("parseUsageTui returns null for everything else", () => {
  it("is null on ordinary terminal output", () => {
    expect(parseUsageTui(["just some", "terminal output", "✻ Hatching… (21s)"])).toBeNull();
  });

  it("is null on Claude Code's permission prompt, which also says `Esc to cancel`", () => {
    expect(parseUsageTui(PERMISSION)).toBeNull();
    expect(parseAuqMenu(PERMISSION), "the prompt still belongs to the menu parser").not.toBeNull();
  });

  it("is null on the period switch alone, with no report under it", () => {
    expect(parseUsageTui(["  d to day · w to week", "  Esc to cancel"])).toBeNull();
  });

  it("does not steal the /plugin TUI", () => {
    const plugin = fixture("plugin-tui.txt");
    expect(parseUsageTui(plugin)).toBeNull();
    expect(parsePluginTui(plugin)).not.toBeNull();
  });
});

describe("the key plans are Claude Code's own keys", () => {
  it("d / w switch the period, with no Enter after them", () => {
    expect(usageDayPlan()).toEqual([{ keys: "d", delayMs: 0 }]);
    expect(usageWeekPlan()).toEqual([{ keys: "w", delayMs: 0 }]);
  });

  it("Back is Esc — never Ctrl+C, which would kill the session", () => {
    expect(usageBackPlan()).toEqual([{ keys: "\x1b", delayMs: 0 }]);
    expect(JSON.stringify(usageBackPlan())).not.toContain("\\u0003");
  });
});

// B315 (Mac QA run 2026-10-23, CC 2.1.309, case C37): Claude Code wraps a long "contributing" row
// onto a second line, its tail aligned under the advice's first column. The card showed only the
// first line ("...md in"); the tail went to the hover text as if it were an explanation.
describe("parseUsageTui — B315: a 'contributing' row Claude Code wrapped onto two lines", () => {
  it("joins the wrapped tail to its row's advice", () => {
    const s = parseUsageTui(WRAPPED_309)!;
    expect(s.insights).toHaveLength(6);
    expect(s.insights[5]!.headline).toBe("11% Read /mock/…/digest-2026-10.md in parts · up to 17k tokens, 3 times");
    expect(s.insights[5]!.detail, "the tail is the row's own text, not its explanation").toBeUndefined();
    // the rows above and the tables under it are read as before
    expect(s.insights[4]!.headline).toBe("17% Stop sessions you no longer need · some ran 8 hours or more");
    expect(s.tables.map((t) => t.title)).toEqual(["Skills", "Subagents", "Plugins"]);
    expect(s.tables[0]!.rows[0]).toEqual({ label: "/alpha-kit-session-close", value: "3%" });
  });

  it("joins only a line at the advice column right under the row (not after a blank, not at another indent)", () => {
    const at = WRAPPED_309.findIndex((l) => /11%\s+Read /.test(l));
    const tail = WRAPPED_309[at + 1]!;
    // after a blank line the same text is not the row's tail
    const afterBlank = [...WRAPPED_309.slice(0, at + 1), "", tail, ...WRAPPED_309.slice(at + 2)];
    expect(parseUsageTui(afterBlank)!.insights[5]!.headline).toBe("11% Read /mock/…/digest-2026-10.md in");
    // B280 review kept: a line at the rows' own indent is not glued on, a deeper one (not at the
    // advice column) is still the row's explanation
    const own = [...WRAPPED_309.slice(0, at + 2), "   Shares are estimates", ...WRAPPED_309.slice(at + 2)];
    expect(parseUsageTui(own)!.insights[5]!.detail).toBeUndefined();
    const deeper = [...WRAPPED_309.slice(0, at + 2), "    left running overnight", ...WRAPPED_309.slice(at + 2)];
    const row = parseUsageTui(deeper)!.insights[5]!;
    expect(row.headline).toBe("11% Read /mock/…/digest-2026-10.md in parts · up to 17k tokens, 3 times");
    expect(row.detail).toBe("left running overnight");
  });

  it("joins a tail that wrapped more than once", () => {
    const at = WRAPPED_309.findIndex((l) => /11%\s+Read /.test(l));
    const three = [...WRAPPED_309.slice(0, at + 2), "        on two days", ...WRAPPED_309.slice(at + 2)];
    expect(parseUsageTui(three)!.insights[5]!.headline).toBe(
      "11% Read /mock/…/digest-2026-10.md in parts · up to 17k tokens, 3 times on two days",
    );
  });
});
