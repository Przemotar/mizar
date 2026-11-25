// s702 (#30): moved from src/components/ResumeList.test.tsx, where it shadowed its namesake in
// __tests__/. Not a duplicate in substance — that one renders the component, this one pins the
// PURE HELPERS underneath it. Named for its subject; not one assertion changed.
// Test-net for formatRelative — the "resumable session" age label (s/m/h/d, then a date past a week).
// Date.now() is pinned via fake timers so the buckets are deterministic.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { formatRelative } from "@/components/session/ResumeList";

const NOW = Date.parse("2026-07-04T12:00:00Z");
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

describe("formatRelative", () => {
  it("buckets recent times into s / m / h / d", () => {
    expect(formatRelative(new Date(NOW - 30_000))).toBe("30s");
    expect(formatRelative(new Date(NOW - 5 * 60_000))).toBe("5m");
    expect(formatRelative(new Date(NOW - 3 * 3_600_000))).toBe("3h");
    expect(formatRelative(new Date(NOW - 2 * 86_400_000))).toBe("2d");
  });
  it("falls back to a date once older than a week", () => {
    const out = formatRelative(new Date(NOW - 10 * 86_400_000));
    expect(out).not.toMatch(/^\d+[smhd]$/); // a formatted date, not a relative bucket
  });
});
