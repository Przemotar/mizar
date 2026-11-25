// B383 (2026-10-26): src-tauri/target/debug reached 46 GB (old test binaries and crate builds in
// debug/deps) and the disk nearly filled. clean-target removes the whole debug dir past its cap.
import { describe, it, expect } from "vitest";
import { debugOverCap, DEBUG_CAP_GB } from "../clean-target.mjs";

const GB = 1024 ** 3;

describe("B383: the debug dir's cap", () => {
  it("THE REPORT: 46 GB of debug is removed", () => {
    expect(debugOverCap(46 * GB)).toBe(true);
  });
  it("a working debug dir under the cap stays (a rebuild costs minutes)", () => {
    expect(DEBUG_CAP_GB).toBe(15);
    expect(debugOverCap(9.6 * GB)).toBe(false);
    expect(debugOverCap(15 * GB)).toBe(false);
    expect(debugOverCap(15 * GB + 1)).toBe(true);
  });
});
