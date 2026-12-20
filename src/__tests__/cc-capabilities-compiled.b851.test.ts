// B851: from 2.1.339 Claude Code's binary holds no JavaScript, and the manifest is built from its help,
// the names still in the binary and the model list it caches. The Rust side (model_catalog.rs) lays the
// same list over the snapshot at run time.
import { describe, expect, it } from "vitest";
import { extractCompiled, overlayCachedList } from "../../scripts/cc-capabilities.mjs";

const entry = <T,>(value: T) => ({ value });
const previous = {
  entries: {
    hookEvents: entry(["PreToolUse", "GoneEvent"]),
    cliFlags: entry(["--model", "--gone-flag", "--quiet-flag"]),
    hiddenFlagsFloor: entry(["--quiet-flag", "--now-public"]),
    modelCapabilities: entry([{ id: "claude-old-1", family: "old", display: "Old 1", window: 200_000, pricing: "t", capabilities: ["effort", "xhigh_effort", "fast_mode"], defaultEffort: null }]),
    modelPricingTiers: entry([{ tier: "t", input: 1, output: 2 }]),
    modelAliases: entry([{ alias: "old", target: "claude-old-1" }]),
  },
};
const help = `  --effort <level>   Effort level for the current session
                     (low, medium, high,
                     max)
  --model <model>    Model
  --now-public       New`;
const list = {
  catalog: {
    config: {
      models: [
        { id: "claude-old-1", name: "Old 1", runtime: { max_input_tokens: 1_000_000, effort_levels: ["low", "high", "max"], default_effort: "high", family: "old" } },
        { id: "claude-new-2-20270101", name: "New 2", runtime: { max_input_tokens: 2_000_000, effort_levels: [], family: "new" } },
      ],
      provider_alias_targets: { old: { default: "claude-old-2" }, new: { default: "claude-new-2" } },
    },
  },
};

describe("B851: the manifest of a compiled Claude Code", () => {
  const got = extractCompiled("..PreToolUse..Interrupt..--model--quiet-flag--now-public", help, previous, list, ["Interrupt", "NotThere"]);

  it("keeps a name only while the binary has it, and takes a new event only if it has that one", () => {
    expect(got.hooks!.value).toEqual(["PreToolUse", "Interrupt"]);
    expect(got.flags!.value).toEqual(["--effort", "--model", "--now-public", "--quiet-flag"]);
    expect(got.hidden!.value).toEqual(["--quiet-flag"]);
    expect(got.effort!.value).toEqual(["low", "medium", "high", "max"]);
  });

  it("lays the cached list over the known models: the account's window is not everyone's", () => {
    const { models, aliases, pricingTiers } = got.catalog!.value;
    expect(models).toEqual([
      { id: "claude-old-1", family: "old", display: "Old 1", window: 200_000, pricing: "t", capabilities: ["effort", "fast_mode", "max_effort"], defaultEffort: "high" },
      { id: "claude-new-2", family: "new", display: "New 2", window: 2_000_000, pricing: null, capabilities: [], defaultEffort: null },
    ]);
    expect(aliases).toEqual([{ alias: "old", target: "claude-old-2" }, { alias: "new", target: "claude-new-2" }]);
    expect(pricingTiers).toHaveLength(1);
    expect(overlayCachedList({ models: [], aliases: [], pricingTiers: [] }, null)).toEqual({ models: [], aliases: [], pricingTiers: [] });
  });
});
