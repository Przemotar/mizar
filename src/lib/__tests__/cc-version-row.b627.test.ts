// B627 (E19: B627 as its line says): Settings > Updates offers Claude Code's own update only when
// its channel has a newer version than the installed one, and says what it could not read.
import { describe, expect, it } from "vitest";
import { ccVersionHeadline } from "@/lib/cc-version-row";

const info = (installed: string | null, available: string | null, error: string | null = null) => ({
  installed,
  available,
  error,
  channel: "latest",
});

describe("B627 the Claude Code version row", () => {
  it("offers the update only for a newer version", () => {
    expect(ccVersionHeadline(info("2.1.332", "2.1.340"))).toEqual({ text: "Claude Code 2.1.340 is available", offer: true });
    expect(ccVersionHeadline(info("2.1.332", "2.1.332")).offer).toBe(false);
    // the stable channel behind a newer install: nothing to offer
    expect(ccVersionHeadline(info("2.1.332", "2.1.326")).offer).toBe(false);
  });

  it("never reads a failed check as up to date", () => {
    expect(ccVersionHeadline(null).offer).toBe(false);
    expect(ccVersionHeadline(info("2.1.332", null, "timed out")).text).toMatch(/Could not read the newest Claude Code \(timed out\)/);
    expect(ccVersionHeadline(info(null, "2.1.332", "not found")).text).toMatch(/could not be read/);
  });
});
