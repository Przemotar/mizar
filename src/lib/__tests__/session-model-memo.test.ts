// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  MEMO_CAP,
  STORAGE_KEY,
  isObservedSource,
  recallIn,
  recallSessionModel,
  rememberIn,
  rememberSessionModel,
  resolveModelChip,
  type SessionModelMap,
} from "../session-model-memo";

describe("session-model memo — pure core", () => {
  it("remembers a model under its session id", () => {
    const m = rememberIn({}, "sess-1", "claude-haiku-4-5-20251001", 1000);
    expect(recallIn(m, "sess-1")).toBe("claude-haiku-4-5-20251001");
  });

  it("a later observation of the same session replaces the earlier one", () => {
    let m = rememberIn({}, "s", "claude-haiku-4-5", 1);
    m = rememberIn(m, "s", "claude-opus-4-8", 2);
    expect(recallIn(m, "s")).toBe("claude-opus-4-8");
    expect(Object.keys(m)).toHaveLength(1);
  });

  it("evicts the OLDEST sessions at the cap — a live-appended store must be bounded", () => {
    let m: SessionModelMap = {};
    for (let i = 0; i < MEMO_CAP + 5; i++) m = rememberIn(m, `s${i}`, "claude-opus-5", i + 1);
    expect(Object.keys(m)).toHaveLength(MEMO_CAP);
    expect(recallIn(m, "s0")).toBeNull(); // oldest gone
    expect(recallIn(m, `s${MEMO_CAP + 4}`)).toBe("claude-opus-5"); // newest kept
  });

  it("ignores empty ids and empty models instead of writing junk", () => {
    expect(rememberIn({}, "", "claude-opus-5", 1)).toEqual({});
    expect(rememberIn({}, "s", "   ", 1)).toEqual({});
  });

  it("recall is shape-guarded — storage content is not trusted", () => {
    expect(recallIn({} as SessionModelMap, "s")).toBeNull();
    expect(recallIn({ s: { model: 42 as unknown as string, at: 1 } }, "s")).toBeNull();
    expect(recallIn({ s: { model: "  ", at: 1 } }, "s")).toBeNull();
    expect(recallIn({ s: { model: "x", at: 1 } }, null)).toBeNull();
  });
});

describe("the chip's precedence (resolveModelChip)", () => {
  const CC = "claude-haiku-4-5-20251001";

  it("what CC reports about itself wins over everything", () => {
    expect(
      resolveModelChip({
        cc: CC,
        transcript: "claude-opus-5",
        remembered: "claude-opus-4-8",
        override: "sonnet-5",
        ccDefault: "claude-fable-5-1[1m]",
      }),
    ).toEqual({ model: CC, source: "cc", alias: null });
  });

  it("THE RELOAD CASE (#16 B): no live source → the session's remembered model, NOT CC's global default", () => {
    // Measured s827: a Haiku pane under an Opus global default showed the Opus default after a
    // window reload, because `overrides.model` was unset and `ccDefault` was the last link.
    const chip = resolveModelChip({
      cc: null,
      transcript: null,
      remembered: CC,
      override: null,
      ccDefault: "claude-opus-5",
    });
    expect(chip).toEqual({ model: CC, source: "remembered", alias: null });
    expect(isObservedSource(chip.source)).toBe(true); // confirmed → no `~`, not dimmed
  });

  it("the picker's intent still beats CC's global default, and reads as an intent", () => {
    const chip = resolveModelChip({ override: "sonnet-5", ccDefault: "claude-opus-5" });
    expect(chip).toEqual({ model: "sonnet-5", source: "override", alias: null });
    expect(isObservedSource(chip.source)).toBe(false); // unconfirmed → `~`
  });

  it("nothing readable says so instead of inventing a model", () => {
    expect(resolveModelChip({})).toEqual({ model: "?", source: "unknown", alias: null });
    expect(resolveModelChip({ cc: "   ", transcript: "" })).toEqual({ model: "?", source: "unknown", alias: null });
    expect(isObservedSource("cc-default")).toBe(false);
  });
});

describe("session-model memo — storage wrapper", () => {
  beforeEach(() => window.localStorage.clear());

  it("round-trips through localStorage", () => {
    rememberSessionModel("sess-42", "claude-haiku-4-5");
    expect(recallSessionModel("sess-42")).toBe("claude-haiku-4-5");
    expect(window.localStorage.getItem(STORAGE_KEY)).toContain("sess-42");
  });

  it("a corrupt payload reads as 'nothing remembered', not as a throw", () => {
    window.localStorage.setItem(STORAGE_KEY, "{not json");
    expect(recallSessionModel("sess-42")).toBeNull();
    window.localStorage.setItem(STORAGE_KEY, "[1,2,3]");
    expect(recallSessionModel("sess-42")).toBeNull();
  });

  it("recall of an unknown session is null, never a stale neighbour", () => {
    rememberSessionModel("a", "claude-opus-5");
    expect(recallSessionModel("b")).toBeNull();
  });
});
