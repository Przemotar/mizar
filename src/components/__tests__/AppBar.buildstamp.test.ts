// s702 — the build stamp must read against the operator's own clock.
//
// It is baked in UTC (vite.config.ts → new Date().toISOString()) and used to be RENDERED in UTC, so
// a build made three minutes ago showed "17:52" on a wall clock reading 19:55. The one instrument
// whose entire job is to answer "am I running the current build?" looked two hours stale — a lie in
// the exact direction that matters. This is also the class of bug that is invisible on a machine set
// to UTC, which is where such code usually gets written.
import { describe, it, expect } from "vitest";
import { formatBuildStampLocal } from "../top-bar/AppBar";

describe("formatBuildStampLocal", () => {
  it("converts the baked UTC stamp into the viewer's local time", () => {
    const out = formatBuildStampLocal("2026-07-14 17:52");
    const expected = new Date("2026-07-14T17:52:00Z");
    const pad = (n: number) => String(n).padStart(2, "0");
    expect(out).toBe(
      `${expected.getFullYear()}-${pad(expected.getMonth() + 1)}-${pad(expected.getDate())} ` +
        `${pad(expected.getHours())}:${pad(expected.getMinutes())}`,
    );
  });

  it("shows what it was given rather than inventing a date it cannot parse", () => {
    expect(formatBuildStampLocal("dev")).toBe("dev");
    expect(formatBuildStampLocal("not-a-date")).toBe("not-a-date");
  });
});
