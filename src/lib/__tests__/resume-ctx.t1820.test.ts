// T1820 (report: resuming a session does not show its context size at the
// start). Measured: a resumed pane tails the transcript from its END (`pty_transcript.rs`
// `tail_from_end_skips_existing_history_emits_only_appends`), so the statusline's only ctx source -
// assistant/result usage events - is silent until the first new reply, and the initial value 0
// rendered `ctx 0%`. Fix: seed from the transcript's last usage row (Rust `ResumeState.ctx_tokens`);
// unknown renders `?`.

import { describe, it, expect, beforeEach } from "vitest";
import { buildStatusline, UNKNOWN_GLYPH } from "@/lib/statusline-bridge";
import { resolveCtxTokens, useResumeCtxStore } from "@/stores/resumeCtxStore";

const base = { credits: 0, msgAgeSecs: null, model: "claude-opus-5-5", effort: "high" };

describe("T1820 ctx on resume", () => {
  beforeEach(() => useResumeCtxStore.setState({ byTab: {} }));

  it("an unmeasured ctx renders `?`, never 0% (the window is known)", () => {
    const sl = buildStatusline({ ...base, ctxTokens: null, ctxLimit: 1_000_000 });
    expect(sl.ctxLabel).toBe(UNKNOWN_GLYPH);
    expect(sl.ctxColor).toBe("unknown");
  });

  it("a measured zero is still a measurement", () => {
    expect(buildStatusline({ ...base, ctxTokens: 0, ctxLimit: 1_000_000 }).ctxLabel).toBe("0%");
  });

  it("resume seeds ctx from the transcript's last usage row, until a live value arrives", () => {
    useResumeCtxStore.getState().seed("tab-1", "uuid-1", 42_003);
    const seed = useResumeCtxStore.getState().byTab["tab-1"];
    expect(resolveCtxTokens(null, seed, "uuid-1")).toBe(42_003);
    expect(buildStatusline({ ...base, ctxTokens: resolveCtxTokens(null, seed, "uuid-1"), ctxLimit: 1_000_000 }).ctxLabel).toBe("4%");
    // The live figure replaces the seed.
    expect(resolveCtxTokens(51_000, seed, "uuid-1")).toBe(51_000);
  });

  it("no usage row in the transcript -> unknown", () => {
    useResumeCtxStore.getState().seed("tab-1", "uuid-1", null);
    expect(resolveCtxTokens(null, useResumeCtxStore.getState().byTab["tab-1"], "uuid-1")).toBeNull();
  });

  it("a seed from a different resumed session is not used", () => {
    useResumeCtxStore.getState().seed("tab-1", "uuid-old", 90_000);
    expect(resolveCtxTokens(null, useResumeCtxStore.getState().byTab["tab-1"], "uuid-new")).toBeNull();
    expect(resolveCtxTokens(null, useResumeCtxStore.getState().byTab["tab-1"], undefined)).toBeNull();
  });
});
