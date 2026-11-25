import { describe, it, expect } from "vitest";
import { SPINNER_VERBS, pickSpinnerVerb } from "../spinner-verbs";

describe("SPINNER_VERBS constant", () => {
  it("contains 60+ unique verbs (claude TUI parity baseline)", () => {
    // Claude TUI rotates through a sizable list — ensure we ported enough.
    expect(SPINNER_VERBS.length).toBeGreaterThanOrEqual(60);
  });

  it("all entries are non-empty strings", () => {
    for (const verb of SPINNER_VERBS) {
      expect(typeof verb).toBe("string");
      expect(verb.length).toBeGreaterThan(0);
    }
  });

  it("entries are unique (no duplicates)", () => {
    const set = new Set(SPINNER_VERBS);
    expect(set.size).toBe(SPINNER_VERBS.length);
  });

  it("entries start z uppercase (display consistency)", () => {
    for (const verb of SPINNER_VERBS) {
      expect(verb[0]).toBe(verb[0]?.toUpperCase());
    }
  });

  it("contains expected sample verbs", () => {
    // Spot-check a few classic verbs ported from claude-code.
    expect(SPINNER_VERBS).toContain("Accomplishing");
    expect(SPINNER_VERBS).toContain("Working");
    expect(SPINNER_VERBS).toContain("Architecting");
  });
});

describe("pickSpinnerVerb", () => {
  it("returns a string z SPINNER_VERBS list", () => {
    for (let i = 0; i < 100; i++) {
      const verb = pickSpinnerVerb();
      expect(SPINNER_VERBS).toContain(verb);
    }
  });

  it("returns different verbs across calls (non-deterministic)", () => {
    // 100 calls — should hit at least 5 distinct verbs (60+ entries pool).
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      seen.add(pickSpinnerVerb());
    }
    expect(seen.size).toBeGreaterThanOrEqual(5);
  });
});
