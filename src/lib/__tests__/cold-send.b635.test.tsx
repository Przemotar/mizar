// @vitest-environment jsdom
// E20 / B635 (his pick V3, no blocking): a typed send into a session over the threshold whose prompt
// cache is gone waits for a second Enter; the first shows the re-read and its cost. Under it, warm,
// or off: straight on.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { coldSendGate, useColdSendStore, type ColdSendInputs } from "@/lib/cold-send";
import { renderColdSendLine } from "@/components/pane-input/ComposerNotices";
import type { SessionCache } from "@/lib/session-cache";

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;
const cold: SessionCache = { kind: "cold", untilMs: NOW - 2 * HOUR, lastMs: NOW - 3 * HOUR - 20 * 60_000, source: "clock" };
const warm: SessionCache = { kind: "warm", untilMs: NOW + 20 * 60_000, lastMs: NOW - 40 * 60_000, source: "clock" };

const inputs = (o: Partial<ColdSendInputs> = {}): ColdSendInputs => ({ tabId: "t1", sessionId: "s1", draft: "go on", tokens: 412_000, model: "claude-opus-5-5", cache: cold, ttlMs: HOUR, now: NOW, ...o });

beforeEach(() => useColdSendStore.setState({ threshold: 200_000, shown: {}, quietUntil: {}, ctx: {} }));
afterEach(cleanup);

const asks = (o: Partial<ColdSendInputs>, threshold = 200_000) => {
  useColdSendStore.setState({ threshold, shown: {}, quietUntil: {} });
  return coldSendGate(inputs(o)) === "hold";
};
const lineFor = (o: Partial<ColdSendInputs> = {}) => {
  useColdSendStore.setState({ shown: {}, quietUntil: {} });
  coldSendGate(inputs(o));
  return useColdSendStore.getState().shown.t1!;
};

describe("E20 / B635: the rule", () => {
  it("asks only over the threshold, with the size known and the cache cold; Off never asks", () => {
    expect(asks({})).toBe(true);
    expect(asks({ tokens: 86_000 })).toBe(false); // small: straight on
    expect(asks({ cache: warm })).toBe(false); // warm: a cache hit
    expect(asks({ tokens: null })).toBe(false); // unknown size: no guess
    expect(asks({ cache: null })).toBe(false); // unknown cache
    expect(asks({}, 0)).toBe(false); // Off
    expect(asks({ tokens: 200_000 })).toBe(true);
  });

  it("says how long it has been idle, the tokens and the cost on the status line's scale", () => {
    const l = lineFor();
    expect(l.idle).toBe("3h 20m");
    expect(l.tokens).toBe("412k");
    expect(l.credits).toMatch(/^≈ [\d.]+K cr$/);
    expect(l.usd).toMatch(/^≈ \$\d+\.\d\d$/);
    // one rate for both: the dollars are the credits back on the USD scale (2/15 per MTok)
    const cr = Number(l.credits.match(/[\d.]+/)![0]) * 1000;
    expect(Math.abs(Number(l.usd.slice(3)) - (cr * 7.5) / 1e6)).toBeLessThan(0.01);
  });

  it("a long prompt's higher rate shows in both figures (Haiku 5.5 over 100K)", () => {
    const h = lineFor({ model: "claude-haiku-5-5" });
    const cr = Number(h.credits.match(/[\d.]+/)![0]) * 1000;
    expect(Math.abs(Number(h.usd.slice(3)) - (cr * 7.5) / 1e6)).toBeLessThan(0.01);
  });
});

describe("E20 / B635: the first Enter holds, the second sends", () => {
  it("holds once with the line, then sends; the pane stays quiet while the cache is warm again", () => {
    expect(coldSendGate(inputs())).toBe("hold");
    expect(useColdSendStore.getState().shown.t1?.tokens).toBe("412k");
    expect(coldSendGate(inputs())).toBe("send");
    expect(useColdSendStore.getState().shown.t1).toBeUndefined();
    // the next message (the reading still says cold until Claude Code reports again) is not asked
    expect(coldSendGate(inputs({ now: NOW + 5 * 60_000 }))).toBe("send");
    // a cache's lifetime later it is cold again: asked again
    expect(coldSendGate(inputs({ now: NOW + HOUR + 1 }))).toBe("hold");
  });

  it("Esc's dismiss keeps nothing sent, and the next Enter asks again", () => {
    expect(coldSendGate(inputs())).toBe("hold");
    useColdSendStore.getState().dismiss("t1");
    expect(useColdSendStore.getState().shown.t1).toBeUndefined();
    expect(coldSendGate(inputs())).toBe("hold");
  });

  it("the line's Enter sends only the words it was shown for, to the same session", () => {
    expect(coldSendGate(inputs())).toBe("hold");
    // he changed the draft: the line is for other words - asked afresh, nothing goes
    expect(coldSendGate(inputs({ draft: "something else" }))).toBe("hold");
    expect(useColdSendStore.getState().shown.t1?.draft).toBe("something else");
    expect(coldSendGate(inputs({ draft: "something else" }))).toBe("send");
    // a new session in the same pane is not quiet because the old one was confirmed
    expect(coldSendGate(inputs({ sessionId: "s2", now: NOW + 60_000 }))).toBe("hold");
  });

  it("goes straight on under the threshold, warm, or Off", () => {
    expect(coldSendGate(inputs({ tokens: 86_000 }))).toBe("send");
    expect(coldSendGate(inputs({ cache: warm }))).toBe("send");
    useColdSendStore.getState().setThreshold(0);
    expect(coldSendGate(inputs())).toBe("send");
    expect(JSON.parse(localStorage.getItem("lc-cold-send-v1")!)).toEqual({ threshold: 0 });
  });

  it("the line names the re-read and the keys", () => {
    render(<>{renderColdSendLine(lineFor())}</>);
    const t = screen.getByTestId("cold-send-line").textContent ?? "";
    expect(t).toMatch(/^Cold for 3h 20m: this send re-reads 412k tokens, ≈ .+ cr \(≈ \$.+ at API prices\)\./);
    expect(t).toMatch(/send · Esc keep draft$/);
  });
});
