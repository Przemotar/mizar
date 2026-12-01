// B276 (owner report 2026-10-22): the resume list says how much context a session carried, and a
// resumed pane's bar keeps that figure until the first new reply measures it.
import { describe, expect, it } from "vitest";
import { approxTokens, resumeContext, resumeContextText, resumeMetaLine } from "@/lib/resume-rows";
import { measuredCtxTokens, resolveCtxTokens, resolveSeedModel, useResumeCtxStore } from "@/stores/resumeCtxStore";
import { contextLimitForDisplay } from "@/lib/statusline-bridge";

describe("B276 the row's context figure", () => {
  it("rounds like a row reads it", () => {
    expect(approxTokens(940)).toBe("~940");
    expect(approxTokens(412_003)).toBe("~412k");
    expect(approxTokens(999_400)).toBe("~999.4k");
    expect(approxTokens(999_960)).toBe("~1M");
    expect(approxTokens(1_240_000)).toBe("~1.2M");
  });

  it("the share is of the model's own window (Claude Code's catalog, `[1m]` = 1M)", () => {
    const c = resumeContext({ context_tokens: 412_003, model: "claude-opus-5-5" })!;
    expect(resumeContextText(c)).toBe("~412k context · 41%");
    expect(resumeContext({ context_tokens: 50_000, model: "claude-haiku-4-5" })?.share).toBe("25%");
    expect(resumeContext({ context_tokens: 3_000, model: "claude-opus-4-8[1m]" })?.share).toBe("<1%");
  });

  it("an unknown window shows the tokens and claims no share", () => {
    const c = resumeContext({ context_tokens: 61_500, model: "mystery-model" })!;
    expect(c.share).toBeNull();
    expect(resumeContextText(c)).toBe("~61.5k context");
    expect(c.title).toContain("no share is claimed");
  });

  it("no usage record shows nothing - never a 0", () => {
    expect(resumeContext({ context_tokens: null, model: "claude-opus-5-5" })).toBeNull();
    expect(resumeContext({ context_tokens: undefined, model: null })).toBeNull();
    expect(resumeContext({ context_tokens: 0, model: "claude-opus-5-5" })).toBeNull();
  });

  it("the Resume dialog's meta line puts it right after the age", () => {
    const now = Date.parse("2026-10-22T12:00:00Z");
    const s = { mtime: now / 1000 - 3 * 3600, context_tokens: 412_003, model: "claude-opus-5-5" };
    expect(resumeMetaLine(s, undefined, now)).toBe("3 h ago · ~412k context · 41%");
    expect(resumeMetaLine({ mtime: s.mtime }, undefined, now)).toBe("3 h ago");
  });
});

describe("B276 the resumed pane's bar keeps its seed through a local row", () => {
  // MEASURED on the owner's transcript: on resume Claude Code appends this row.
  const synthetic = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };

  it("a <synthetic> or zero-usage row measures nothing", () => {
    expect(measuredCtxTokens(synthetic, "<synthetic>")).toBeNull();
    expect(measuredCtxTokens(synthetic, "claude-opus-5-5")).toBeNull();
    expect(measuredCtxTokens({ input_tokens: 5, cache_read_input_tokens: 9 }, "<synthetic>")).toBeNull();
    expect(measuredCtxTokens(undefined)).toBeNull();
  });

  it("a real reply measures input + cache creation + cache read, output excluded", () => {
    // A whole usage record, as the transcript carries it: the output count is there and must not count.
    const usage = { input_tokens: 3, cache_creation_input_tokens: 2_000, cache_read_input_tokens: 410_000, output_tokens: 99 };
    expect(measuredCtxTokens(usage, "claude-opus-5-5")).toBe(412_003);
  });

  it("the seed stands until a measured figure replaces it", () => {
    const seed = { resumeUuid: "u-1", tokens: 412_003 };
    const live = measuredCtxTokens(synthetic, "<synthetic>");
    expect(resolveCtxTokens(live, seed, "u-1")).toBe(412_003);
    expect(resolveCtxTokens(500_000, seed, "u-1")).toBe(500_000);
  });
});

describe("B276 the seeded figure has a window before the first reply", () => {
  it("the resumed transcript's model is a window candidate for this resume only", () => {
    useResumeCtxStore.setState({ byTab: {} });
    useResumeCtxStore.getState().seed("tab-1", "u-1", 412_003, null, "claude-opus-5-5");
    const seed = useResumeCtxStore.getState().byTab["tab-1"];
    expect(resolveSeedModel(seed, "u-1")).toBe("claude-opus-5-5");
    expect(resolveSeedModel(seed, "u-other")).toBeNull();
    expect(resolveSeedModel(undefined, "u-1")).toBeNull();
    // no live model, no intent, no settings default: the transcript's model alone gives the window
    expect(contextLimitForDisplay([null, null, null, null, resolveSeedModel(seed, "u-1")], 412_003)).toBe(1_000_000);
    expect(contextLimitForDisplay([null, null, null, null, null], 412_003)).toBeNull();
  });
});

describe("B276 the window's model candidates", () => {
  it("a resumed session's own model wins over the settings default", async () => {
    const { ctxWindowModels } = await import("@/lib/statusline-bridge");
    const resumed = ctxWindowModels({ resumed: true, own: [null, null, null, "claude-haiku-4-5"], settingsDefault: "opus[1m]" });
    expect(contextLimitForDisplay(resumed, 50_000)).toBe(200_000);
    // no own model: the default is the only evidence
    expect(ctxWindowModels({ resumed: true, own: [null, "<synthetic>"], settingsDefault: "opus[1m]" })).toContain("opus[1m]");
    // a fresh spawn runs the default, so it stays a candidate (T569)
    expect(ctxWindowModels({ resumed: false, own: ["claude-sonnet-4-6"], settingsDefault: "sonnet[1m]" })).toContain("sonnet[1m]");
  });
});
