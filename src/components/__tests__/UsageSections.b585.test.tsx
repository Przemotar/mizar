// @vitest-environment jsdom
//
// B585 (19) (readers audit 2026-11-20, QA case C37 on real Claude Code 2.1.329): the /usage card
// dropped "What's contributing to your usage?" with its caveat and the "Session" heading over the
// cost lines, and /cost looked identical to /usage although Claude Code puts the Session block first
// for /cost. Both sections are carried, in Claude Code's order.

import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, cleanup } from "@testing-library/react";
import { UsageTuiCard } from "../prompts/UsageTuiCard";
import { parseUsageTui } from "@/lib/pty-usage-tui";

afterEach(cleanup);

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "..", "lib", "tui-fixtures", name), "utf8");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}

const noop = () => {};
const order = (text: string, words: string[]) => words.map((w) => text.indexOf(w));

describe("B585 (19) - /usage and /cost carry both sections in Claude Code's order", () => {
  it("/usage: limits, What's contributing (+ caveat), Session; /cost: Session first", () => {
    const usage = render(<UsageTuiCard screen={parseUsageTui(fixture("usage-tui-ratelimited-2.1.329.txt"))!} onPeriod={noop} onBack={noop} />);
    const u = usage.container.textContent ?? "";
    const uAt = order(u, ["Current week", "What's contributing to your usage?", "Approximate · sessions on this computer only", "Session", "Estimated cost"]);
    expect(uAt.every((i) => i >= 0)).toBe(true);
    expect([...uAt].sort((a, b) => a - b)).toEqual(uAt);
    cleanup();

    const cost = render(<UsageTuiCard screen={parseUsageTui(fixture("cost-tui-session-first-2.1.329.txt"))!} onPeriod={noop} onBack={noop} />);
    const c = cost.container.textContent ?? "";
    const cAt = order(c, ["Session", "Estimated cost", "Current week", "What's contributing to your usage?"]);
    expect(cAt.every((i) => i >= 0)).toBe(true);
    expect([...cAt].sort((a, b) => a - b)).toEqual(cAt);
  });
});
