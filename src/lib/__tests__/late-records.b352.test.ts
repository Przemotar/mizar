// B352 (from the B317 review): the previous turn's closing reply and done line, written by Claude
// Code before he sent his next message by hand but landing after it, are placed above his bubble.
import { describe, it, expect } from "vitest";
import { finalizeAssistantMessage, placeBeforeLaterSends, recordTime } from "../message-reducers";
import type { RenderedMessage } from "../claude-session";

const T0 = Date.parse("2026-10-26T15:20:00.000Z");
const user = (id: string, ts: number): RenderedMessage => ({ id, role: "user", contentBlocks: [{ type: "text", text: id }], timestamp: ts, finalized: true });
const sys = (text: string, ts: number): RenderedMessage => ({ id: `sys-${ts}`, role: "system", contentBlocks: [{ type: "system", text }], timestamp: ts, finalized: true });
const ids = (rows: RenderedMessage[]) => rows.map((r) => r.id);

describe("B352 placeBeforeLaterSends", () => {
  const before = [user("user-1", T0 - 60_000), user("user-local-a", T0 + 2_000)];

  it("puts a row written before his send above the bubble", () => {
    expect(ids(placeBeforeLaterSends(before, sys("done", T0), T0))).toEqual(["user-1", "sys-" + T0, "user-local-a"]);
  });

  it("appends a row written after his send, or one with no time", () => {
    expect(ids(placeBeforeLaterSends(before, sys("done", T0 + 5_000), T0 + 5_000)).at(-1)).toBe("sys-" + (T0 + 5_000));
    expect(ids(placeBeforeLaterSends(before, sys("done", T0), null)).at(-1)).toBe("sys-" + T0);
  });

  it("moves only past his own trailing sends, never past a reply or a record from the transcript", () => {
    const rows = [user("user-local-a", T0 + 2_000), sys("other", T0 + 3_000), user("user-local-b", T0 + 4_000)];
    expect(ids(placeBeforeLaterSends(rows, sys("late", T0), T0))).toEqual(["user-local-a", "sys-" + (T0 + 3_000), "sys-" + T0, "user-local-b"]);
    const echoed = [user("user-a", T0 + 2_000)];
    expect(ids(placeBeforeLaterSends(echoed, sys("late", T0), T0))).toEqual(["user-a", "sys-" + T0]);
  });

  it("reads a record's ISO time", () => {
    expect(recordTime("2026-10-26T15:20:00.000Z")).toBe(T0);
    expect(recordTime(undefined)).toBeNull();
    expect(recordTime("not a time")).toBeNull();
  });
});

describe("B352 finalizeAssistantMessage", () => {
  it("places a late closing reply above his newer bubble, stamped with its record time", () => {
    const prev = [user("user-1", T0 - 60_000), user("user-local-a", T0 + 2_000)];
    const evt = { type: "assistant" as const, timestamp: "2026-10-26T15:20:00.000Z", message: { id: "msg_late", content: [{ type: "text", text: "All done." }] } };
    const out = finalizeAssistantMessage(prev, evt);
    expect(ids(out)).toEqual(["user-1", "msg_late", "user-local-a"]);
    expect(out[1]!.timestamp).toBe(T0);
  });

  it("appends as before when the record carries no time", () => {
    const prev = [user("user-local-a", T0 + 2_000)];
    const out = finalizeAssistantMessage(prev, { type: "assistant", message: { id: "m", content: [{ type: "text", text: "x" }] } });
    expect(ids(out)).toEqual(["user-local-a", "m"]);
  });
});
