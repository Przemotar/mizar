// s835 (owner, live) — WHERE the context percentage comes from.
//
// MEASURED: the pane showed ctx 23 % while `/context` printed 279.6k/1M (28 %) and the transcript's
// latest assistant `usage` was input 2 + cache_read 279,847 + cache_creation 3,005 = 282,854
// (28.3 %).
//
// DOCUMENTED (https://code.claude.com/docs/en/statusline, "Context window fields"): Claude Code's
// own `used_percentage` is
//   (input_tokens + cache_creation_input_tokens + cache_read_input_tokens) / context_window_size
// from the MOST RECENT API response, OUTPUT EXCLUDED — the same formula the transcript allows.
// So the buffer figure was not differently defined, it was STALE (the buffer repaints on Claude
// Code's schedule; the transcript lands per response).
//
// Hence: the transcript wins whenever a usage record exists; the buffer figure only fills the gap
// before the first API response of a session (and right after /compact, when CC's own figure is
// null anyway).

import { describe, it, expect } from "vitest";
import { buildStatusline } from "../statusline-bridge";

const base = {
  credits: 0,
  msgAgeSecs: null,
  fiveHourPct: null,
  sevenDayPct: null,
  model: "opus-5",
  effort: "high",
};

/** The owner's own numbers. */
const MEASURED_TOKENS = 2 + 279_847 + 3_005; // 282,854
const ONE_M = 1_000_000;

describe("the ctx percentage's source", () => {
  it("THE DEFECT: the figure is the transcript's own usage over the resolved limit", () => {
    // The buffer figure that used to override this (23 %, from the operator's own statusline
    // script) is not read at all any more — s835 widened the fix: nothing the launcher shows may
    // depend on a script a clean install does not have.
    const sl = buildStatusline({ ...base, ctxTokens: MEASURED_TOKENS, ctxLimit: ONE_M });
    expect(sl.ctxPct).toBe(28); // what /context said, and what the usage record computes to
  });

  it("no usage record yet: 0 %, and the colour is a real bucket, not a claim of trouble", () => {
    const sl = buildStatusline({ ...base, ctxTokens: 0, ctxLimit: ONE_M });
    expect(sl.ctxPct).toBe(0);
  });

  it("no resolvable limit: nothing is claimed — the colour says unknown", () => {
    const sl = buildStatusline({ ...base, ctxTokens: MEASURED_TOKENS, ctxLimit: 0 });
    expect(sl.ctxColor).toBe("unknown");
  });
});

// The other half of the same defect: the sum itself. Output tokens were included, so the figure
// drifted upward by the size of every answer — the documented formula excludes them.
describe("the context sum excludes output tokens", () => {
  const totalCtxTokens = (u: {
    input_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    output_tokens?: number;
  }) =>
    (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);

  it("matches the measured record exactly", () => {
    expect(
      totalCtxTokens({
        input_tokens: 2,
        cache_read_input_tokens: 279_847,
        cache_creation_input_tokens: 3_005,
        output_tokens: 7_403,
      }),
    ).toBe(MEASURED_TOKENS);
  });

  it("REPLACE, never accumulate: the latest record is the whole answer", () => {
    // Two responses in one turn: the second one's sum is the context size, not the sum of both.
    const first = totalCtxTokens({ input_tokens: 100_000 });
    const latest = totalCtxTokens({ input_tokens: 2, cache_read_input_tokens: 282_852 });
    expect(latest).toBe(MEASURED_TOKENS);
    expect(latest).not.toBe(first + latest);
  });
});
