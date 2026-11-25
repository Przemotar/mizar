// B236 (F26): the one compact relative-time format (relative-time.ts) - "5m ago", not "5 min ago".
import { describe, it, expect } from "vitest";
import { timeAgo } from "@/lib/time-ago";

const NOW = 1_700_000_000_000;

describe("timeAgo", () => {
  it("shows 'just now' for very recent (<10s)", () => {
    expect(timeAgo(NOW - 5_000, NOW)).toBe("just now");
  });
  it("shows seconds under a minute", () => {
    expect(timeAgo(NOW - 30_000, NOW)).toBe("30s ago");
  });
  it("shows minutes under an hour", () => {
    expect(timeAgo(NOW - 5 * 60_000, NOW)).toBe("5m ago");
  });
  it("shows hours under a day", () => {
    expect(timeAgo(NOW - 2 * 3_600_000, NOW)).toBe("2h ago");
  });
  it("shows days beyond a day", () => {
    expect(timeAgo(NOW - 3 * 86_400_000, NOW)).toBe("3d ago");
  });
  it("clamps a future/zero timestamp to 'just now'", () => {
    expect(timeAgo(NOW + 5_000, NOW)).toBe("just now");
    expect(timeAgo(NOW, NOW)).toBe("just now");
  });

  // Merged in from the duplicate flat-file copy (s702, #30). The samples above pick values in the
  // MIDDLE of each bucket, which is exactly where an off-by-one at a boundary hides — these pin the
  // edges themselves, so the pair's coverage survives the merge instead of being halved by it.
  it("steps at the bucket EDGES, not just mid-bucket", () => {
    expect(timeAgo(NOW - 9_999, NOW)).toBe("just now");
    expect(timeAgo(NOW - 10_000, NOW)).toBe("10s ago");
    expect(timeAgo(NOW - 59_000, NOW)).toBe("59s ago");
    expect(timeAgo(NOW - 60_000, NOW)).toBe("1m ago");
    expect(timeAgo(NOW - 59 * 60_000, NOW)).toBe("59m ago");
    expect(timeAgo(NOW - 60 * 60_000, NOW)).toBe("1h ago");
    expect(timeAgo(NOW - 23 * 3_600_000, NOW)).toBe("23h ago");
    expect(timeAgo(NOW - 24 * 3_600_000, NOW)).toBe("1d ago");
  });
});
