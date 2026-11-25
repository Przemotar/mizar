// L004 finding 13 (audit s853): the shortcuts dialog showed "Phase 4B", "s839", "Session 185" and
// "localStorage" - notes for the people who built it, not for someone using it.
import { describe, it, expect } from "vitest";
import { SHORTCUTS } from "../registry";

const INTERNAL = /\b(Phase \d|slice [A-Z]\b|Session \d|s\d{3}\b|T\d{3,}\b|Round \d|localStorage|agents\.toml|Portfolio)/;

describe("L004 shortcut text reads for a stranger", () => {
  it("no label or note carries a phase / session / card number or a storage internal", () => {
    const bad = SHORTCUTS.flatMap((s) => [s.label, s.notes ?? ""]).filter((t) => INTERNAL.test(t));
    expect(bad).toEqual([]);
  });

  it("no view switch: the Normal / Debug usage mode is gone (B264)", () => {
    expect(SHORTCUTS.find((s) => s.id === "nav.cycle-view-mode")).toBeUndefined();
  });
});
