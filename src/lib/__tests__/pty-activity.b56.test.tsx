// @vitest-environment jsdom
//
// B56 (owner report 2026-10-05 13:16): "there is no handling of API error". Claude Code 2.1.289
// drew, in place of its spinner, `✻ API error · Retrying in 0s · attempt 2/7`; the pane showed a
// plain "Forging… (27s · esc to interrupt)". The transcript has no record of the retry (checked:
// only `turn_duration` system rows), so the screen is the only source.
//
// The screen below is transcribed row for row from the report's raw-terminal shot (99x26; the
// plugin's name anonymised). Not a byte capture: an API error cannot be produced on demand.
//
// FAILS BEFORE: extractStatusFromLines returned null for this screen, so nothing reached the row.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { extractApiRetry, extractStatusFromLines, mergeStatusFrame } from "../pty-activity";
import { SpinnerRow } from "@/components/claude/SpinnerRow";

afterEach(cleanup);

const SCREEN = [
  "",
  " Claude Code v2.1.289",
  " Opus 5.5 with high effort · Claude Max",
  " ~\\work\\alpha",
  "",
  "❯ /plugin:setup",
  "",
  "✻ API error · Retrying in 0s · attempt 2/7",
  "",
  "─".repeat(99),
  "❯ ",
  "─".repeat(99),
  "  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents",
];

describe("B56 - Claude Code retrying a failed API call", () => {
  it("THE CASE: the retry row is read from the screen", () => {
    expect(extractApiRetry(SCREEN)).toBe("API error · Retrying in 0s · attempt 2/7");
    const status = extractStatusFromLines(SCREEN);
    expect(status).not.toBeNull();
    expect(status!.apiRetry).toBe("API error · Retrying in 0s · attempt 2/7");
  });

  it("the spinner verb seen before the error stays, the retry rides under it", () => {
    const before = extractStatusFromLines(["✻ Forging… (27s · esc to interrupt)"]);
    const merged = mergeStatusFrame(before, extractStatusFromLines(SCREEN), Date.now());
    expect(merged!.verb).toBe("Forging");
    expect(merged!.apiRetry).toBe("API error · Retrying in 0s · attempt 2/7");
  });

  it("the row shows it, and a turn without it shows nothing extra", () => {
    const { rerender } = render(<SpinnerRow startedAt={Date.now() - 27000} liveVerb="Forging" liveRetry="API error · Retrying in 0s · attempt 2/7" />);
    expect(screen.getByTestId("spinner-api-retry").textContent).toBe("API error · Retrying in 0s · attempt 2/7");
    rerender(<SpinnerRow startedAt={Date.now() - 27000} liveVerb="Forging" />);
    expect(screen.queryByTestId("spinner-api-retry")).toBeNull();
  });

  it("prose that mentions an API error is not the retry row", () => {
    expect(extractApiRetry(["● The API error we saw yesterday is fixed; retrying is not needed."])).toBeNull();
    expect(extractApiRetry(["  The API error came back."])).toBeNull();
  });
});
