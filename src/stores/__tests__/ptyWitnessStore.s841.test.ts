// s841 point 1 - the attribute-independent half of "is this the operator's unsent text?".
// The launcher carries every byte he sends to a session, so text on the CLI's composer row that it
// never witnessed is not his. Unknown is not zero: a session with no record answers `null`.

import { describe, it, expect, beforeEach } from "vitest";
import { usePtyWitnessStore } from "../ptyWitnessStore";

beforeEach(() => usePtyWitnessStore.setState({ bySession: {} }));

describe("ptyWitnessStore", () => {
  it("has no opinion about a session it never saw (unknown, not 'he typed nothing')", () => {
    expect(usePtyWitnessStore.getState().witnessed("s1")).toBeNull();
    expect(usePtyWitnessStore.getState().isWitnessed("s1", "8 A, 9 A")).toBeNull();
  });

  it("recognises what the operator typed, keystroke by keystroke", () => {
    const s = usePtyWitnessStore.getState();
    for (const ch of "install tmux") s.note("s1", ch);
    expect(usePtyWitnessStore.getState().isWitnessed("s1", "install tmux")).toBe(true);
  });

  it("THE CASE: text the launcher never saw him type is not his", () => {
    usePtyWitnessStore.getState().note("s1", "ok");
    expect(usePtyWitnessStore.getState().isWitnessed("s1", "8 A, 9 A")).toBe(false);
  });

  it("a CR ends the message: what was typed before it is no longer on the row", () => {
    const s = usePtyWitnessStore.getState();
    s.note("s1", "first message");
    s.note("s1", "\r");
    expect(usePtyWitnessStore.getState().isWitnessed("s1", "first message")).toBe(false);
    expect(usePtyWitnessStore.getState().witnessed("s1")).toBe("");
  });

  it("control bytes are not text: arrows and escapes do not become witnessed content", () => {
    usePtyWitnessStore.getState().note("s1", "[B[A");
    expect(usePtyWitnessStore.getState().witnessed("s1")).toBe("");
  });

  it("a redraw that re-spaces the row still matches", () => {
    usePtyWitnessStore.getState().note("s1", "fix the   lint errors");
    expect(usePtyWitnessStore.getState().isWitnessed("s1", "fix the lint errors")).toBe(true);
  });

  it("an empty row claims nothing", () => {
    usePtyWitnessStore.getState().note("s1", "x");
    expect(usePtyWitnessStore.getState().isWitnessed("s1", "   ")).toBe(true);
  });

  it("a send from the composer clears the record", () => {
    const s = usePtyWitnessStore.getState();
    s.note("s1", "half typed");
    s.reset("s1");
    expect(usePtyWitnessStore.getState().witnessed("s1")).toBe("");
    expect(usePtyWitnessStore.getState().isWitnessed("s1", "half typed")).toBe(false);
  });
});
