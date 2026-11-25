// B50 (owner report 2026-10-02 14:37): after a resume the bar printed `msg ?` until the first
// message was sent. The resume state now carries the last message's time (Rust
// `ResumeState.last_message_ts_ms`), and the bar counts from it until a live request is seen.

import { describe, it, expect, beforeEach } from "vitest";
import { buildStatusline, UNKNOWN_GLYPH } from "@/lib/statusline-bridge";
import { resolveLastMessageAt, useResumeCtxStore } from "@/stores/resumeCtxStore";

describe("B50 msg age on resume", () => {
  beforeEach(() => useResumeCtxStore.setState({ byTab: {} }));

  it("a resumed pane counts from the transcript's last message", () => {
    const at = Date.now() - 5 * 60_000;
    useResumeCtxStore.getState().seed("tab-1", "uuid-1", 42_003, at);
    const seed = useResumeCtxStore.getState().byTab["tab-1"];
    expect(resolveLastMessageAt(null, seed, "uuid-1")).toBe(at);
    const msgAgeSecs = (Date.now() - at) / 1000;
    const sl = buildStatusline({ credits: 0, msgAgeSecs, model: "claude-opus-5-5", effort: "high", ctxTokens: 1, ctxLimit: 1_000_000 });
    expect(sl.msgAge).not.toBe(UNKNOWN_GLYPH);
    expect(sl.msgAge).toMatch(/5m/);
  });

  it("a live request wins over the seed", () => {
    useResumeCtxStore.getState().seed("tab-1", "uuid-1", null, 1_000);
    const seed = useResumeCtxStore.getState().byTab["tab-1"];
    expect(resolveLastMessageAt(2_000, seed, "uuid-1")).toBe(2_000);
  });

  it("a seed of another session, or none, stays unknown", () => {
    useResumeCtxStore.getState().seed("tab-1", "uuid-1", null, 1_000);
    const seed = useResumeCtxStore.getState().byTab["tab-1"];
    expect(resolveLastMessageAt(null, seed, "uuid-2")).toBeNull();
    expect(resolveLastMessageAt(null, undefined, "uuid-1")).toBeNull();
    useResumeCtxStore.getState().seed("tab-2", "uuid-1", null);
    expect(resolveLastMessageAt(null, useResumeCtxStore.getState().byTab["tab-2"], "uuid-1")).toBeNull();
  });
});
