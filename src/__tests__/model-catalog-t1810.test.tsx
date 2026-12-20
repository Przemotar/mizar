// @vitest-environment jsdom
//
// T1810 (s848) - a model Claude Code ships after this build is handled with no code change.
//
// The launcher reads the model catalog out of the INSTALLED binary at launch (`live_model_catalog`,
// src-tauri/src/model_catalog.rs) and every model surface reads the catalog in force: the picker's
// rows and its "latest" set, the context window, the effort scoping and the price. These tests
// install a fake NEWER catalog with a model id nothing in src/ has ever heard of and check that each
// surface answers for it from the catalog alone.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import {
  CC_MANIFEST_VERSION,
  CC_MODEL_CAPABILITIES,
  effortLevelsForModel,
  installLiveModelCatalog,
  latestModelIds,
  modelCapability,
  modelCatalog,
  modelCatalogNote,
  type LiveModelCatalog,
  type ModelCatalog,
} from "@/generated/cc-capabilities";
import { calcCredits, getContextLimit, priceFor } from "@/lib/statusline-bridge";
import { ModelPicker, pickerRow } from "@/components/pane-input/ModelPicker";
import { parseModelCatalog } from "../../scripts/cc-capabilities.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = resolve(HERE, "..", "..");

const NEW_ID = "claude-opus-6";
function newerCatalog(): ModelCatalog {
  const baked = modelCatalog();
  return {
    models: [
      ...baked.models,
      {
        id: NEW_ID,
        family: "opus",
        display: "Opus 6",
        window: 2_000_000,
        pricing: "tier_6_30",
        capabilities: ["effort", "max_effort", "xhigh_effort"],
        defaultEffort: "low",
      },
    ],
    pricingTiers: [...baked.pricingTiers, { tier: "tier_6_30", input: 6, output: 30, cacheRead: 0.6 }],
    aliases: baked.aliases.map((a) => (a.alias === "opus" ? { alias: "opus", target: NEW_ID } : a)),
  };
}
function installNewer(ccVersion = "9.9.9"): void {
  const live: LiveModelCatalog = { ccVersion, catalog: newerCatalog(), error: null };
  installLiveModelCatalog(live);
}

afterEach(() => {
  cleanup();
  installLiveModelCatalog(null);
});

describe("T1810 - one parser, two implementations", () => {
  it("the generator parses the real 2.1.280 catalog excerpt into the shared expected rows", () => {
    // The Rust runtime parser is held to the SAME expected file (model_catalog.rs tests).
    const fixture = readFileSync(join(HERE, "fixtures", "cc-model-catalog.2.1.280.txt"), "utf8");
    const expected = JSON.parse(readFileSync(join(HERE, "fixtures", "cc-model-catalog.expected.json"), "utf8"));
    expect(parseModelCatalog(fixture)).toEqual(expected);
  });

  it("B91: a tier with a nested long_prompt rate (2.1.295 haiku_55) is read, not dropped", () => {
    // The Rust runtime parser is held to the SAME expected file (model_catalog.rs tests).
    const fixture = readFileSync(join(HERE, "fixtures", "cc-model-catalog.2.1.295-haiku55.txt"), "utf8");
    const expected = JSON.parse(
      readFileSync(join(HERE, "fixtures", "cc-model-catalog.2.1.295-haiku55.expected.json"), "utf8"),
    );
    const got = parseModelCatalog(fixture);
    expect(got).toEqual(expected);
    const haiku = got!.pricingTiers.find((t: { tier: string }) => t.tier === "haiku_55");
    expect(haiku).toMatchObject({ input: 0.1, output: 0.5, longPrompt: { aboveTokens: 100_000, input: 0.5, output: 2.5 } });
    expect(got!.pricingTiers.some((t: { tier: string }) => t.tier === "long_prompt")).toBe(false);
  });

  it("B91: Haiku 5.5 is priced from its own tier, and at the long-prompt rate above 100K", () => {
    expect(priceFor("claude-haiku-5-5")).toMatchObject({ input: 0.1, output: 0.5, source: "catalog" });
    const small = calcCredits({ input_tokens: 1_000, output_tokens: 1_000 }, "claude-haiku-5-5");
    const large = calcCredits({ input_tokens: 1_000, cache_read_input_tokens: 150_000, output_tokens: 1_000 }, "claude-haiku-5-5");
    // cache reads are free on the credit scale; above 100K the input and output rates are 5x
    expect(large).toBeCloseTo(small * 5, 6);
  });

  it("a row never borrows a field from its neighbour (the pre-T1810 2000-char slice did)", () => {
    // Two rows as the bundle wrote them: the first carries no default_effort, and the old extractor
    // gave it the NEXT row's. (The manifest's own 4.6 rows have one since B851, from the cached list.)
    const row = (id: string, more: string) => `{id:"claude-${id}",family:"x",context:{window:2e5},pricing:"t",capabilities:["effort"]${more}}`;
    const read = parseModelCatalog(`pricing_tiers:{t:{input:1,output:2}},models:[${row("a-1", "")},${row("b-1", ',default_effort:"high"')}],aliases:{}`);
    expect(read!.models.map((m: { defaultEffort: string | null }) => m.defaultEffort)).toEqual([null, "high"]);
  });

  it("the committed manifest carries the price tiers and aliases the UI reads", () => {
    expect(modelCatalog().pricingTiers.length).toBeGreaterThan(3);
    expect(modelCatalog().aliases.map((a) => a.alias)).toContain("opus");
    const manifest = readFileSync(join(LAUNCHER, "src", "generated", `cc-capabilities.${CC_MANIFEST_VERSION}.json`), "utf8");
    expect(JSON.parse(manifest).entries.modelPricingTiers.policy).toBe("pin");
  });
});

describe("T1810 - a model unknown to the build, from a newer catalog", () => {
  it("is described with no code change: window, default effort, effort levels, price", () => {
    expect(modelCapability(NEW_ID)).toBeNull(); // the build has never heard of it
    installNewer();
    expect(modelCapability(NEW_ID)?.display).toBe("Opus 6");
    expect(getContextLimit(NEW_ID)).toBe(2_000_000);
    expect(effortLevelsForModel(NEW_ID)).toContain("xhigh");
    expect(priceFor(NEW_ID)).toMatchObject({ input: 6, output: 30, source: "catalog" });
    expect(calcCredits({ input_tokens: 15, output_tokens: 15 }, NEW_ID)).toBeCloseTo(15 * 6 * (2 / 15) + 15 * 30 * (2 / 15), 6);
  });

  it("the bare alias follows the catalog to the new model", () => {
    installNewer();
    expect(getContextLimit("opus")).toBe(2_000_000);
    expect(latestModelIds()).toContain("opus-6");
    expect(pickerRow("opus").description).toContain("Opus 6");
  });

  it("the picker lists it with its window and effort default", () => {
    installNewer();
    render(
      <ModelPicker
        tabId="tab-1"
        agentId="alpha"
        label="alpha"
        currentModel="opus"
        availableModels={["opus"]}
        onClose={() => {}}
      />,
    );
    const name = screen.getByText("Opus 6");
    const row = name.closest("div")!.parentElement!;
    expect(within(row).getByText("2M context window")).toBeTruthy();
    expect(within(row).getByText(/default effort low/)).toBeTruthy();
    expect(within(row).getByText(/\$6\/\$30 per MTok/)).toBeTruthy();
  });

  it("a failed read keeps the committed catalog in force", () => {
    installLiveModelCatalog({ ccVersion: "9.9.9", catalog: null, error: "anchor not found" });
    expect(modelCapability(NEW_ID)).toBeNull();
    expect(modelCatalog().models).toBe(CC_MODEL_CAPABILITIES);
  });
});

describe("T1810 - the note instead of silent drift", () => {
  it("says nothing before the first read or when the versions match", () => {
    expect(modelCatalogNote()).toBeNull();
    installNewer(CC_MANIFEST_VERSION);
    expect(modelCatalogNote()).toBeNull();
  });

  it("an informational line when the installed Claude Code is newer and was read", () => {
    installNewer("9.9.9");
    expect(modelCatalogNote()).toMatchObject({ level: "info" });
    expect(modelCatalogNote()!.text).toContain("9.9.9");
  });

  it("a warning, shown in the picker, when the newer install could not be read", () => {
    installLiveModelCatalog({ ccVersion: "9.9.9", catalog: null, error: "anchor not found" });
    const note = modelCatalogNote()!;
    expect(note.level).toBe("warn");
    expect(note.text).toContain("9.9.9");
    expect(note.text).toContain(CC_MANIFEST_VERSION);
    render(<ModelPicker tabId="t" agentId="a" label="a" currentModel="opus" onClose={() => {}} />);
    expect(screen.getByRole("alert").textContent).toContain("could not be read");
  });
});
