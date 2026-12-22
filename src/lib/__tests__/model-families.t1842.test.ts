// T1842 (owner s849 14:19): the pickers list the newest model of each family with its version; the
// rest sit behind "All models…". Fixture: a catalog with several versions per family, one family
// with no alias, and one family the launcher has never heard of.

import { describe, it, expect } from "vitest";
import type { ModelCatalog, ModelCapability } from "@/generated/cc-capabilities";
import { latestPerFamily, olderModels, resolvedModelName } from "@/lib/model-families";

const row = (id: string, family: string, display: string): ModelCapability => ({
  id,
  family,
  display,
  window: 200_000,
  pricing: null,
  capabilities: [],
  defaultEffort: null,
});

const CATALOG: ModelCatalog = {
  models: [
    row("claude-3-5-haiku", "haiku", "Haiku 3.5"),
    row("claude-haiku-4-5", "haiku", "Haiku 4.5"),
    row("claude-sonnet-4-6", "sonnet", "Sonnet 4.6"),
    row("claude-sonnet-5", "sonnet", "Sonnet 5"),
    row("claude-opus-4-7", "opus", "Opus 4.7"),
    row("claude-opus-5", "opus", "Opus 5"),
    row("claude-opus-5-5", "opus", "Opus 5.5"),
    row("claude-fable-5", "fable", "Fable 5"),
    row("claude-fable-5-1", "fable", "Fable 5.1"),
    // no alias, unknown to the launcher: must still appear (generic, not a hardcoded list)
    row("claude-zephyr-1", "zephyr", "Zephyr 1"),
    row("claude-zephyr-1-2", "zephyr", "Zephyr 1.2"),
  ],
  pricingTiers: [],
  aliases: [
    { alias: "opus", target: "claude-opus-5-5" },
    { alias: "sonnet", target: "claude-sonnet-5" },
    { alias: "haiku", target: "claude-haiku-4-5" },
    { alias: "fable", target: "claude-fable-5-1" },
  ],
};

describe("T1842 - the newest model of each family", () => {
  it("one per family, Opus · Fable · Sonnet · Haiku first, an unknown family after them", () => {
    const l = latestPerFamily(CATALOG);
    expect(l.map((f) => f.label)).toEqual(["Opus 5.5", "Fable 5.1", "Sonnet 5", "Haiku 4.5", "Zephyr 1.2"]);
    // a family alias is what gets stored (it follows the next release); no alias -> the id
    expect(l.map((f) => f.value)).toEqual(["opus", "fable", "sonnet", "haiku", "zephyr-1-2"]);
  });

  it("the alias decides where it has one, even if a row looks newer", () => {
    const pinned: ModelCatalog = { ...CATALOG, aliases: [{ alias: "opus", target: "claude-opus-5" }] };
    expect(latestPerFamily(pinned).find((f) => f.family === "opus")!.label).toBe("Opus 5");
  });

  it("the older versions are behind the expander, newest first, same family order", () => {
    expect(olderModels(CATALOG).map((m) => m.display)).toEqual([
      "Opus 5",
      "Opus 4.7",
      "Fable 5",
      "Sonnet 4.6",
      "Haiku 3.5",
      "Zephyr 1",
    ]);
  });

  it("the launch chip's label resolves an alias to its versioned name", () => {
    // the committed catalog (2.1.354) resolves `opus` to Opus 5.6
    expect(resolvedModelName("opus")).toBe("Opus 5.6");
    expect(resolvedModelName("opus-5-5")).toBe("Opus 5.5");
    expect(resolvedModelName("some-unknown-model")).toBe("some-unknown-model");
  });
});
