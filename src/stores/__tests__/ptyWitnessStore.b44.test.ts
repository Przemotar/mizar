// B44 (reports 2026-10-01 14:41 and 21:12): a message with pasted images stayed in Claude Code's
// input line, and the pane showed a running turn with the long-turn warning instead of the T1855
// retry + "not sent". The row read `[Image #1] [Image #2]<text>`; the launcher had witnessed
// `<text>\n\n<path> <path>`. The line breaks were dropped (words glued) and the placeholders were
// looked up as text, so the row was "not his", went to the suggestion ghost, and `tuiComposer`
// stayed null - the stranded-send join never ran.
//
// FAILS BEFORE: isWitnessed answered false for the reported row.

import { describe, it, expect, beforeEach } from "vitest";
import { usePtyWitnessStore } from "../ptyWitnessStore";
import { attributeComposer } from "@/lib/pty-activity";
import { findStrandedBubble } from "@/lib/stranded-send";

const BODY = "It loaded after I said ok. Looks like it works.\nSo we can treat the other files the same way.";
const PATHS = "C:\\tmp\\clip-1.png C:\\tmp\\clip-2.png";
// What Claude Code draws on its input row once it has taken the two paths in.
const ROW = "[Image #1] [Image #2]It loaded after I said ok. Looks like it works. So we can treat the other files the same way.";

beforeEach(() => usePtyWitnessStore.setState({ bySession: {} }));

describe("B44: a stranded send with images is the operator's text", () => {
  it("the row with image placeholders matches the witnessed payload", () => {
    usePtyWitnessStore.getState().note("s1", `${BODY}\n\n${PATHS}`);
    expect(usePtyWitnessStore.getState().isWitnessed("s1", ROW)).toBe(true);
  });

  it("a row cut to its first visual line still matches", () => {
    usePtyWitnessStore.getState().note("s1", `${BODY}\n\n${PATHS}`);
    expect(usePtyWitnessStore.getState().isWitnessed("s1", "[Image #1] [Image #2]It loaded after I said ok.")).toBe(true);
  });

  it("a multi-line message keeps its words apart", () => {
    usePtyWitnessStore.getState().note("s1", "first line\nsecond line");
    expect(usePtyWitnessStore.getState().isWitnessed("s1", "first line second line")).toBe(true);
  });

  it("a row of placeholders only is the operator's when something was sent", () => {
    usePtyWitnessStore.getState().note("s1", PATHS);
    expect(usePtyWitnessStore.getState().isWitnessed("s1", "[Image #1]")).toBe(true);
  });

  it("text nobody typed next to a placeholder is still not the operator's", () => {
    usePtyWitnessStore.getState().note("s1", `${BODY}\n\n${PATHS}`);
    expect(usePtyWitnessStore.getState().isWitnessed("s1", "[Image #1]run the migration now")).toBe(false);
  });

  it("end to end: the row becomes typed text and finds the unconfirmed bubble", () => {
    usePtyWitnessStore.getState().note("s1", `${BODY}\n\n${PATHS}`);
    const witnessed = usePtyWitnessStore.getState().isWitnessed("s1", ROW);
    const { typed } = attributeComposer({ typed: ROW, suggestion: null }, witnessed);
    expect(typed).toBe(ROW);
    const bubble = { bubbleId: "b1", state: "unknown" as const, text: BODY, sessionId: "s1", at: 1 };
    expect(findStrandedBubble([bubble], "s1", typed)).toBe("b1");
  });
});
