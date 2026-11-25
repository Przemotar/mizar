// @vitest-environment jsdom
//
// T1817 — the calm pane state that replaces the unknown-menu card at a usage limit: which limit,
// CC's reset time with a countdown, "resumes automatically", and one action.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { parseUsageLimitBanner, minutesUntilClock } from "@/lib/cc-usage-limit";
import { UsageLimitNotice, usageLimitNoticeText } from "../app/UsageLimitNotice";
import { LIMIT_SCREEN } from "@/lib/__tests__/fixtures/limit-screen";

afterEach(cleanup);

describe("T1817 UsageLimitNotice", () => {
  it("countdown to CC's own wall clock, rolling over midnight; a day-qualified reset is not guessed", () => {
    expect(minutesUntilClock("1:30am", new Date(2026, 8, 23, 0, 42))).toBe(48);
    expect(minutesUntilClock("8pm", new Date(2026, 8, 23, 21, 0))).toBe(23 * 60);
    expect(minutesUntilClock("Mon 9am", new Date(2026, 8, 23, 0, 42))).toBeNull();
  });

  it("which limit, reset, countdown, resumes automatically; one action, no menu chrome", () => {
    const limit = parseUsageLimitBanner(LIMIT_SCREEN)!;
    const now = new Date(2026, 8, 23, 0, 42);
    expect(usageLimitNoticeText(limit, now)).toBe(
      "Session limit reached · resumes automatically at 1:30am (in 48m)",
    );
    const onCancel = vi.fn();
    render(<UsageLimitNotice limit={limit} onCancel={onCancel} now={now} />);
    expect(screen.getByTestId("usage-limit-notice").textContent).toContain("resumes automatically at 1:30am");
    expect(screen.queryByText(/WAITING FOR YOUR ANSWER/i)).toBeNull();
    expect(screen.queryByText(/navigate/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel the wait" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("a reached limit with no auto-continue offers no cancel", () => {
    const limit = parseUsageLimitBanner(["● Usage limit reached"])!;
    render(<UsageLimitNotice limit={limit} onCancel={() => {}} now={new Date()} />);
    expect(screen.getByTestId("usage-limit-notice").textContent).toContain("Usage limit reached");
    expect(screen.queryByRole("button", { name: "Cancel the wait" })).toBeNull();
  });
});
