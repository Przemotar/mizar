// T1645 acceptance 5 — the effort dropdown is scoped to the model, against Claude Code's OWN
// registry (generated from the installed binary, drift-gated), never a hand-written table.
//
// This reverses the s829 decision not to build per-model effort. That decision's stated reason was
// "a registry here would be a snapshot of someone else's table" — true of a hand-copy, and not
// true of a generated, gated extraction, which is the whole mechanism T1645 exists to provide.
// The measurement that reopened it: CC 2.1.278's bundle carries the registry in full, with
// `capabilities:["effort","max_effort","xhigh_effort",…]` and `default_effort` per model.

import { describe, expect, it } from "vitest";
import {
  CC_EFFORT_LEVELS,
  CC_MODEL_CAPABILITIES,
  effortLevelsForModel,
  modelCapability,
} from "@/generated/cc-capabilities";

describe("the registry the scoping reads", () => {
  it("has the models the launcher actually spawns", () => {
    expect(CC_MODEL_CAPABILITIES.length).toBeGreaterThanOrEqual(15);
    for (const id of ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5", "claude-fable-5"]) {
      expect(modelCapability(id), `${id} missing from the registry`).toBeTruthy();
    }
  });

  it("carries a context window and a capability list per row", () => {
    const o5 = modelCapability("opus-5")!;
    expect(o5.window).toBeGreaterThan(0);
    expect(o5.capabilities).toContain("effort");
    expect(o5.defaultEffort).toBeTruthy();
  });
});

describe("the levels offered per model", () => {
  it("offers nothing for a model with no effort capability (Haiku 4.5 — the card's case)", () => {
    expect(modelCapability("claude-haiku-4-5")!.capabilities).not.toContain("effort");
    expect(effortLevelsForModel("claude-haiku-4-5")).toEqual([]);
  });

  it("withholds xhigh from a model that has effort but not xhigh_effort", () => {
    // Measured on 2.1.278: Sonnet 4.6 and Opus 4.6.
    for (const id of ["claude-sonnet-4-6", "claude-opus-4-6"]) {
      const levels = effortLevelsForModel(id)!;
      expect(levels, id).not.toContain("xhigh");
      expect(levels, id).toContain("high");
    }
  });

  it("offers the full set for a model that has the lot", () => {
    expect(effortLevelsForModel("claude-opus-5")).toEqual([...CC_EFFORT_LEVELS]);
  });

  it("matches a dated snapshot id and ignores the [1m] hint", () => {
    expect(effortLevelsForModel("claude-sonnet-4-6-20260101")).toEqual(effortLevelsForModel("sonnet-4-6"));
    expect(effortLevelsForModel("claude-opus-5[1m]")).toEqual(effortLevelsForModel("opus-5"));
  });
});

describe("the anti-allow-list rule — absence NEVER subtracts", () => {
  // The guard rail that separates this table from `MODEL_ALLOWED`, whose deletion in s790 was
  // forced by it dropping `--model` for the owner's most-used model. `null` = do not scope.
  it("does not scope a model the registry has never heard of", () => {
    expect(effortLevelsForModel("claude-opus-9")).toBeNull();
    expect(effortLevelsForModel("some-future-model-nobody-has-shipped")).toBeNull();
  });

  it("does not scope a bare alias or the auto sentinel — CC resolves those server-side", () => {
    expect(effortLevelsForModel("opus")).toBeNull();
    expect(effortLevelsForModel("auto")).toBeNull();
    expect(effortLevelsForModel(null)).toBeNull();
    expect(effortLevelsForModel("")).toBeNull();
  });

  it("every KNOWN model still offers at least the levels CC says it has", () => {
    // A scoping bug that returned [] for everything would pass every test above but silently
    // disable effort across the app. Assert the shape of the whole table instead.
    const withEffort = CC_MODEL_CAPABILITIES.filter((m) => m.capabilities.includes("effort"));
    expect(withEffort.length).toBeGreaterThan(5);
    for (const m of withEffort) {
      expect(effortLevelsForModel(m.id)!.length, m.id).toBeGreaterThan(0);
    }
  });
});
