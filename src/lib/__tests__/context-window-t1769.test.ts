// T1769 point 1 (owner, s845 15:59, two screenshots) — THE CASE, with his own numbers.
//
// His Opus 5 pane's `/context` printed `36.8k / 1m tokens (4 %)`; the launcher's statusline printed
// `ctx 18 %`, which is 36 800 / 200 000. Measured cause (this machine's transcripts, 2026-09-17):
// Claude Code writes the model as `claude-opus-5` with no `[1m]` marker, and `MODEL_LIMITS` had no
// `opus-5` row at all - so the bare `opus` row answered for it with a 200 k window.
//
// FAILS BEFORE: `getContextLimit("claude-opus-5")` returned 200_000 and the bar showed 18 %.

import { describe, it, expect } from "vitest";
import {
  buildStatusline,
  contextLimitForDisplay,
  getContextLimit,
} from "@/lib/statusline-bridge";

const HIS_TOKENS = 36_800;
const base = {
  ctxTokens: HIS_TOKENS,
  credits: 0,
  msgAgeSecs: 10,
  model: "opus-5",
  effort: "high",
};

describe("the ctx percentage is computed against the window the pane actually runs", () => {
  it("THE CASE: his 36.8k on Opus 5 reads 4 %, the figure /context prints", () => {
    const limit = contextLimitForDisplay(["claude-opus-5", null], HIS_TOKENS);
    expect(limit).toBe(1_000_000);
    const sl = buildStatusline({ ...base, ctxLimit: limit });
    expect(sl.ctxLabel).toBe("4%");
  });

  it("a 200k model is still measured against 200k (the s836 haiku scar)", () => {
    const limit = contextLimitForDisplay(["claude-haiku-4-5", null], HIS_TOKENS);
    expect(limit).toBe(200_000);
    expect(buildStatusline({ ...base, ctxLimit: limit }).ctxLabel).toBe("18%");
  });

  it("the [1m] marker decides for ANY model, including one this table never heard of", () => {
    expect(getContextLimit("claude-something-7[1m]")).toBe(1_000_000);
  });

  it("an unknown window prints the tokens, not a percentage of a guess", () => {
    const limit = contextLimitForDisplay(["claude-something-7", null], HIS_TOKENS);
    expect(limit).toBeNull();
    const sl = buildStatusline({ ...base, ctxLimit: limit });
    expect(sl.ctxLabel).toBe("36.8k");
    expect(sl.ctxColor).toBe("unknown");
  });

  it("and with nothing measured at all it still says nothing", () => {
    const sl = buildStatusline({ ...base, ctxTokens: 0, ctxLimit: null });
    expect(sl.ctxLabel).toBe("?");
    expect(sl.ctxColor).toBe("unknown");
  });
});
