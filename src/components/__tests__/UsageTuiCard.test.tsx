// @vitest-environment jsdom
//
// T1794 (s847 batch-8) — the card that replaced "open the raw terminal" for `/usage` and `/cost`.
// The screen below is what `parseUsageTui` returns for the real capture
// (`src/lib/tui-fixtures/usage-tui.txt`, CC 2.1.278), so the card is tested against the shape it
// will actually be handed.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { UsageTuiCard, longestLabel } from "../prompts/UsageTuiCard";
import { parseUsageTui } from "@/lib/pty-usage-tui";
import { appCss } from "@/__tests__/helpers/app-css";

const HERE = dirname(fileURLToPath(import.meta.url));
const lines = readFileSync(join(HERE, "..", "..", "lib", "tui-fixtures", "usage-tui.txt"), "utf8").split(/\r?\n/);
const SCREEN = parseUsageTui(lines.slice(lines.findIndex((l) => l.trim() === "---") + 1))!;

afterEach(cleanup);

describe("UsageTuiCard", () => {
  it("renders the report Claude Code drew: insights, tables and the credits line", () => {
    render(<UsageTuiCard screen={SCREEN} onPeriod={() => {}} onBack={() => {}} />);
    const card = screen.getByTestId("usage-tui-card");
    // B19 (layout A): the headline % is the figure, the rest of the sentence beside it.
    const first = card.querySelector("[data-usage-insight='1']")!;
    expect(first.querySelector(".lc-usage-figure")!.textContent).toBe("90%");
    expect(first.textContent).toContain("of your usage was at >150k context");
    expect(card.textContent).toContain("Subagents");
    // A table row: the label, a bar scaled to the share, the value.
    const row = card.querySelector("[data-usage-row='worker-one']")!;
    expect(row.querySelector(".lc-usage-value")!.textContent).toBe("40%");
    expect((row.querySelector(".lc-usage-bar > i") as HTMLElement).style.width).toBe("40%");
    expect(screen.getByTestId("usage-tui-credits").textContent).toContain("/usage-credits");
  });

  it("names the period in its header and hides the partial-view warning when it read the head", () => {
    render(<UsageTuiCard screen={SCREEN} onPeriod={() => {}} onBack={() => {}} />);
    expect(screen.getByTestId("usage-tui-card").textContent).toContain("last 24h");
    expect(screen.queryByTestId("usage-tui-partial")).toBeNull();
  });

  it("SAYS SO when the report's head scrolled out of the buffer", () => {
    render(
      <UsageTuiCard screen={{ ...SCREEN, period: null, partial: true }} onPeriod={() => {}} onBack={() => {}} />,
    );
    expect(screen.getByTestId("usage-tui-partial").textContent).toContain("scrolled away");
  });

  it("B278: says the BOTTOM is cut when the report runs below Claude Code's screen", () => {
    render(
      <UsageTuiCard
        screen={{ ...SCREEN, partial: true, topCut: false, bottomCut: true }}
        onPeriod={() => {}}
        onBack={() => {}}
      />,
    );
    const text = screen.getByTestId("usage-tui-partial").textContent!;
    expect(text).toContain("end of this report is past the bottom");
    expect(text).not.toContain("scrolled away");
  });

  it("offers the two period rows by index and drives Claude Code's own keys", () => {
    const onPeriod = vi.fn();
    render(<UsageTuiCard screen={SCREEN} onPeriod={onPeriod} onBack={() => {}} />);
    const rows = screen.getAllByTestId("usage-tui-row");
    expect(rows.map((r) => r.getAttribute("data-usage-index"))).toEqual(["1", "2"]);
    fireEvent.click(rows[1]!);
    expect(onPeriod).toHaveBeenCalledWith("week");
    fireEvent.keyDown(screen.getByTestId("usage-tui-card"), { key: "d" });
    expect(onPeriod).toHaveBeenLastCalledWith("day");
    fireEvent.keyDown(screen.getByTestId("usage-tui-card"), { key: "1" });
    expect(onPeriod).toHaveBeenLastCalledWith("day");
  });

  it("leaves through Back and through Esc — the operator is never stuck behind it", () => {
    const onBack = vi.fn();
    render(<UsageTuiCard screen={SCREEN} onPeriod={() => {}} onBack={onBack} />);
    fireEvent.click(screen.getByTestId("usage-tui-back"));
    expect(onBack).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByTestId("usage-tui-card"), { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(2);
  });
});

// B250 B3 (QA run 2026-10-19, CC 2.1.303): the report while its per-model breakdown is unavailable -
// limit bars, CC's own scanning / rate-limited lines, `r to retry`, and no period switch.
const lines303 = readFileSync(
  join(HERE, "..", "..", "lib", "tui-fixtures", "usage-tui-ratelimited-2.1.303.txt"),
  "utf8",
).split(/\r?\n/);
const SCREEN_303 = parseUsageTui(lines303.slice(lines303.findIndex((l) => l.trim() === "---") + 1))!;

describe("UsageTuiCard — the 2.1.303 rate-limited report", () => {
  it("draws the limit bars with their reset lines and CC's own unavailable line", () => {
    render(<UsageTuiCard screen={SCREEN_303} onPeriod={() => {}} onBack={() => {}} onRetry={() => {}} />);
    const bar = screen.getByTestId("usage-tui-card").querySelector("[data-usage-limit='Current session']")!;
    expect(bar.querySelector(".lc-usage-value")!.textContent).toBe("34%");
    expect((bar.querySelector(".lc-usage-bar > i") as HTMLElement).style.width).toBe("34%");
    expect(bar.textContent).toContain("Resets 3:10pm");
    expect(screen.getAllByTestId("usage-tui-note").map((n) => n.textContent)).toContain(
      "Per-model breakdown unavailable (rate limited — try again in a moment)",
    );
    expect(screen.queryByTestId("usage-tui-partial")).toBeNull();
  });

  it("offers Retry (CC's r) and no Day | Week the screen does not offer", () => {
    const onRetry = vi.fn();
    const onPeriod = vi.fn();
    render(<UsageTuiCard screen={SCREEN_303} onPeriod={onPeriod} onBack={() => {}} onRetry={onRetry} />);
    expect(screen.queryAllByTestId("usage-tui-row")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("usage-tui-retry"));
    fireEvent.keyDown(screen.getByTestId("usage-tui-card"), { key: "r" });
    expect(onRetry).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(screen.getByTestId("usage-tui-card"), { key: "d" });
    expect(onPeriod).not.toHaveBeenCalled();
  });
});

// B280 (2.1.308): the full report's "What's contributing to your limits usage?" recommendation rows
// (`89%  Give "general-purpose" subagents a cheaper model`) were dropped; the card lists them under
// Claude Code's own heading and caveat, each as its share and its advice.
const lines308 = readFileSync(join(HERE, "..", "..", "lib", "tui-fixtures", "usage-tui-full-2.1.308.txt"), "utf8").split(
  /\r?\n/,
);
const SCREEN_308 = parseUsageTui(lines308.slice(lines308.findIndex((l) => l.trim() === "---") + 1))!;

describe("UsageTuiCard — the full 2.1.308 report", () => {
  it("lists the recommendation rows with their share, under the heading and its caveat", () => {
    render(<UsageTuiCard screen={SCREEN_308} onPeriod={() => {}} onBack={() => {}} />);
    const card = screen.getByTestId("usage-tui-card");
    const rows = [...card.querySelectorAll("[data-usage-insight]")];
    expect(rows).toHaveLength(5);
    expect(rows[0]!.querySelector(".lc-usage-figure")!.textContent).toBe("89%");
    expect(rows[0]!.textContent).toContain('Give "general-purpose" subagents a cheaper model');
    expect(rows[1]!.textContent).toContain("run /clear");
    const heading = screen.getByTestId("usage-tui-insights-title");
    expect(heading.textContent).toBe("What's contributing to your limits usage?");
    // Claude Code's own sentence, verbatim: not the launcher's uppercase table-title label (review)
    expect(heading.classList.contains("lc-usage-table-title")).toBe(false);
    expect(heading.classList.contains("lc-usage-insights-title")).toBe(true);
    expect(screen.getByTestId("usage-tui-insights-note").textContent).toContain("Approximate");
    // under the limit bars
    const limits = screen.getByTestId("usage-tui-limits");
    const insights = screen.getByTestId("usage-tui-insights");
    expect(limits.compareDocumentPosition(insights) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the older report draws no heading it did not read", () => {
    render(<UsageTuiCard screen={SCREEN} onPeriod={() => {}} onBack={() => {}} />);
    expect(screen.queryByTestId("usage-tui-insights-title")).toBeNull();
    expect(screen.queryByTestId("usage-tui-insights-note")).toBeNull();
  });
});

// B315 (Mac QA run 2026-10-23): skill names were cut at a fixed 16ch with hundreds of px free. The
// card hands the longest table label to CSS, which sizes the name column to it (capped there).
describe("UsageTuiCard - B315: the name column fits the longest name", () => {
  it("measures the longest table label in characters, the limit bars aside", () => {
    expect(longestLabel(SCREEN.tables)).toBe(Math.max(...SCREEN.tables.flatMap((t) => t.rows.map((r) => r.label.length))));
    const long = { title: "Skills", rows: [{ label: "/alpha-kit-session-close", value: "3%" }, { label: "/demo-skill", value: "1%" }] };
    expect(longestLabel([long])).toBe(24);
    expect(longestLabel([])).toBe(0);
  });

  it("sets it on the card, and every name keeps its full text in title", () => {
    const tables = [{ title: "Skills", rows: [{ label: "/beta-kit:unit-test-runner", value: "2%" }] }];
    render(<UsageTuiCard screen={{ ...SCREEN, tables }} onPeriod={() => {}} onBack={() => {}} />);
    const card = screen.getByTestId("usage-tui-card");
    expect(card.style.getPropertyValue("--lc-usage-label-chars")).toBe("26");
    expect(card.querySelector("[data-usage-row='/beta-kit:unit-test-runner'] .lc-usage-label")!.getAttribute("title")).toBe(
      "/beta-kit:unit-test-runner",
    );
  });
});

// B322: the plan-limit bars started ~7 px left of the tables' bars at 1600 px - the limit rows had a
// fixed 24ch name column of their own. One template for every row; a card with limit rows raises the
// shared column's floor to 24ch (the gate's 315 states measure the bars at one x).
describe("UsageTuiCard - B322: the limit rows share the tables' name column", () => {
  const css = appCss();
  /** The declarations of one exact selector's rule, up to its closing brace. */
  const rule = (sel: string) => {
    const at = css.indexOf(`\n${sel} {`);
    return at < 0 ? null : css.slice(at, css.indexOf("}", at));
  };

  it("no limit-row template of its own; the one row template reads the floor", () => {
    expect(rule(".lc-usage-row--limit") ?? "").not.toMatch(/grid-template-columns/);
    expect(rule(".lc-usage-row")).toMatch(/grid-template-columns:[^;]*var\(--lc-usage-name-floor, 16ch\)/);
    expect(rule(".lc-usage:has(.lc-usage-limits)")).toMatch(/--lc-usage-name-floor:\s*24ch/);
  });
});
