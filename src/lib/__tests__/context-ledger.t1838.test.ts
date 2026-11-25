// T1838 SPEC v2 - the pure helpers over the transcript ledger.
import { describe, it, expect } from "vitest";
import { explainedPct, isJump, startSegments, topRequest, turnRequests, turnTopItems } from "@/lib/context-ledger";
import { LEDGER } from "./context-ledger.fixture";

describe("context-ledger helpers", () => {
  it("a turn's requests never include request 0 (the session start)", () => {
    expect(turnRequests(LEDGER, 1).map((r) => r.idx)).toEqual([1, 2]);
    expect(turnRequests(LEDGER, 3).map((r) => r.idx)).toEqual([4, 5]);
  });

  it("a jump is a request whose measured delta reaches the threshold", () => {
    expect(LEDGER.requests.filter((r) => isJump(r, 5000)).map((r) => r.idx)).toEqual([2]);
    expect(isJump(LEDGER.requests[0]!, 1)).toBe(false);
    expect(topRequest(LEDGER)?.idx).toBe(2);
  });

  it("the turn's heaviest items merge repeats by kind + label", () => {
    const items = turnTopItems(LEDGER, 1);
    expect(items[0]!.label).toBe("Run the test suite");
    const t3 = turnTopItems(LEDGER, 3);
    expect(t3.find((i) => i.label.startsWith("thinking"))).toBeTruthy();
    expect(t3.map((i) => i.est_tokens)).toEqual([...t3.map((i) => i.est_tokens)].sort((a, b) => b - a));
  });

  it("explained share is items / measured delta, n/a for no growth", () => {
    expect(explainedPct(LEDGER.requests[2]!)).toBe(100);
    expect(explainedPct({ ...LEDGER.requests[2]!, delta: -10 })).toBeNull();
  });

  it("the startup strip: files, skills, attachments, prompt, system prompt, then the residual", () => {
    const seg = startSegments(LEDGER);
    expect(seg.map((s) => s.group)).toEqual([
      "CLAUDE.md",
      "CLAUDE.md",
      "Skill listing",
      "Attachments",
      "Attachments",
      "First message",
      "System prompt",
      "Tool schemas",
    ]);
    expect(seg[seg.length - 1]).toMatchObject({ residual: true, tokens: 4496 });
  });
});
