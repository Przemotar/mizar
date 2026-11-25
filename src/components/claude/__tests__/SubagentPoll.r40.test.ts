// R40: the viewer's 2 s poll re-parsed and re-rendered every row even when the transcript had not
// changed; an unchanged answer now has the same signature and is skipped. R38: the per-agent cache
// is capped instead of living for the whole run.
import { describe, it, expect } from "vitest";
import { transcriptSignature, SUBAGENT_CACHE_MAX } from "../SubagentViewer";

const msg = (text: string) => ({ role: "assistant", blocks: [{ kind: "text", text }], timestamp: null });

describe("R40 - an unchanged transcript is recognised", () => {
  it("the same answer twice has the same signature", () => {
    const a = { messages: [msg("one"), msg("two")], last_activity_ms: 5, model: "m" };
    expect(transcriptSignature(a)).toBe(transcriptSignature({ ...a, messages: [...a.messages] }));
  });
  it("an appended message, a newer activity or an edited last message changes it", () => {
    const a = { messages: [msg("one")], last_activity_ms: 5, model: "m" };
    const base = transcriptSignature(a);
    expect(transcriptSignature({ ...a, messages: [msg("one"), msg("two")] })).not.toBe(base);
    expect(transcriptSignature({ ...a, last_activity_ms: 6 })).not.toBe(base);
    expect(transcriptSignature({ ...a, messages: [msg("one, streamed further")] })).not.toBe(base);
  });
  it("R38: the cache has a cap", () => {
    expect(SUBAGENT_CACHE_MAX).toBeGreaterThan(0);
    expect(SUBAGENT_CACHE_MAX).toBeLessThanOrEqual(50);
  });
});
