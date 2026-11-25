import { describe, it, expect } from "vitest";
import { spinnerPhaseFromEvent } from "@/lib/spinner-phase";
import type { StreamJsonEvent } from "@/lib/stream-json";

describe("spinnerPhaseFromEvent", () => {
  it("returns 'thinking' on a thinking_delta stream event", () => {
    const evt = {
      type: "stream_event",
      message_id: "m1",
      event: { delta: { type: "thinking_delta", thinking: "hmm…" } },
    } as StreamJsonEvent;
    expect(spinnerPhaseFromEvent(evt)).toBe("thinking");
  });

  it("returns 'working' on a text_delta stream event", () => {
    const evt = {
      type: "stream_event",
      message_id: "m1",
      event: { delta: { type: "text_delta", text: "Hi" } },
    } as StreamJsonEvent;
    expect(spinnerPhaseFromEvent(evt)).toBe("working");
  });

  it("returns 'working' on a finalized assistant event (thinking already done)", () => {
    const evt = {
      type: "assistant",
      message: { id: "m1", role: "assistant", model: "x", content: [{ type: "text", text: "done" }] },
    } as StreamJsonEvent;
    expect(spinnerPhaseFromEvent(evt)).toBe("working");
  });

  it("returns null on a result event (no phase change)", () => {
    const evt = { type: "result", session_id: "s1" } as StreamJsonEvent;
    expect(spinnerPhaseFromEvent(evt)).toBeNull();
  });

  it("returns null on a system init event", () => {
    const evt = { type: "system", subtype: "init", session_id: "s1", model: "x" } as StreamJsonEvent;
    expect(spinnerPhaseFromEvent(evt)).toBeNull();
  });

  it("returns null on an input_json_delta (tool args streaming, not a phase signal)", () => {
    const evt = {
      type: "stream_event",
      message_id: "m1",
      event: { delta: { type: "input_json_delta", partial_json: "{" } },
    } as StreamJsonEvent;
    expect(spinnerPhaseFromEvent(evt)).toBeNull();
  });

  // Merged from the duplicate flat copy (s702, #30): a USER event must not move the spinner either.
  // The other copy covered system + result; this was the one event nobody pinned — and a user echo
  // arriving mid-turn is exactly the sort of thing that would flip the spinner back to "working".
  it("returns null on a user event (an echo is not a phase change)", () => {
    expect(
      spinnerPhaseFromEvent({ type: "user", message: { role: "user", content: [] } } as StreamJsonEvent),
    ).toBeNull();
  });
});
