import { describe, it, expect, beforeEach } from "vitest";
import { factsFromAssistantRecord, useSessionFactsStore } from "@/stores/sessionFactsStore";

// B93 (cc-update 2.1.295): every report of 2026-10-07..09 said "Model: unknown" - a PTY session has
// no init record. The assistant records carry the model (and, since 2.1.29x, `effort`).
describe("B93 - the model and effort an assistant record reports", () => {
  beforeEach(() => useSessionFactsStore.setState({ byTab: {} }));

  it("reads message.model and the record's effort (the probe's 2.1.295 shape)", () => {
    const rec = { type: "assistant", effort: "high", requestedModel: "haiku", message: { model: "claude-haiku-5-5" } };
    expect(factsFromAssistantRecord(rec)).toEqual({ model: "claude-haiku-5-5", effort: "high" });
  });

  it("falls back to requestedModel, and says null rather than guessing", () => {
    expect(factsFromAssistantRecord({ requestedModel: "opus" })).toEqual({ model: "opus", effort: null });
    expect(factsFromAssistantRecord({ message: {} })).toEqual({ model: null, effort: null });
    expect(factsFromAssistantRecord(null)).toEqual({ model: null, effort: null });
  });

  it("a record without effort keeps the effort an earlier one gave", () => {
    const { note } = useSessionFactsStore.getState();
    note("t1", { model: "claude-opus-5-5", effort: "medium" });
    note("t1", factsFromAssistantRecord({ message: { model: "claude-opus-5-5" } }));
    expect(useSessionFactsStore.getState().byTab.t1).toEqual({ model: "claude-opus-5-5", effort: "medium" });
  });
});
