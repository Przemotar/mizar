// s836 point O - the render half of "one message, one bubble".

import { describe, it, expect } from "vitest";
import { appendLocalUserEcho } from "@/lib/message-reducers";
import type { RenderedMessage } from "@/lib/claude-session";

const existing = (id: string, text: string, ts: number): RenderedMessage =>
  ({
    id,
    role: "user",
    contentBlocks: [{ type: "text", text }],
    timestamp: ts,
    finalized: true,
  }) as unknown as RenderedMessage;

describe("appendLocalUserEcho", () => {
  it("THE CASE: three delivery attempts of one message draw ONE bubble", () => {
    let msgs: RenderedMessage[] = [];
    for (let i = 0; i < 3; i += 1) {
      msgs = appendLocalUserEcho(msgs, { id: "user-local-msg-1", text: "ok", timestamp: 1000 + i });
    }
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.timestamp).toBe(1000); // the FIRST draw, not the last attempt
  });

  it("keeps the bubble where it was first drawn", () => {
    const start = [existing("user-local-msg-1", "first", 10), existing("a-1", "answer", 20)];
    const after = appendLocalUserEcho(start, {
      id: "user-local-msg-1",
      text: "first",
      timestamp: 30,
    });
    expect(after).toBe(start); // same array: nothing moved, nothing re-rendered
  });

  it("a genuinely new message still appends", () => {
    const start = [existing("user-local-msg-1", "first", 10)];
    const after = appendLocalUserEcho(start, {
      id: "user-local-msg-2",
      text: "second",
      timestamp: 20,
    });
    expect(after).toHaveLength(2);
    expect(after[1]!.contentBlocks[0]).toMatchObject({ type: "text", text: "second" });
  });
});
