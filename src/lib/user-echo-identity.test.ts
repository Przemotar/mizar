// T1790 — a message's identity is the sender's id, not its words.
//
// `isLocalUserEcho` only ever answered "is this row an echo?", so every caller then had to guess
// WHICH bubble it was the echo of, and all of them guessed the same way: the last user message.
// Send "A", send "B", and A's row — arriving with its pictures or its folded paste — landed on B.
//
// The id the composer already stamps (`user-local-<echoId>`, carried through the queue) is what
// identifies the bubble; text equality stays as the pairing signal (a resumed session's bubbles
// predate every id — the card requires the fallback to stay), but a bubble can now absorb exactly
// ONE row, so the same words sent twice are two messages.

import { describe, expect, it } from "vitest";
import {
  appendLocalUserEcho,
  claimLocalUserEcho,
  findLocalUserEcho,
  isLocalUserEcho,
} from "./message-reducers";

const send = (prev: Parameters<typeof appendLocalUserEcho>[0], id: string, text: string) =>
  appendLocalUserEcho(prev, { id: `user-local-${id}`, text, timestamp: Date.now() });

describe("the same text sent twice", () => {
  it("stays two messages: the second row cannot re-claim the first bubble", () => {
    let msgs = send([], "a", "ok");
    const first = findLocalUserEcho(msgs, "ok");
    expect(first).toBe(0);
    msgs = claimLocalUserEcho(msgs, first);

    msgs = send(msgs, "b", "ok");
    const second = findLocalUserEcho(msgs, "ok");
    expect(second, "the second row must find the SECOND bubble, not the claimed first").toBe(1);
    msgs = claimLocalUserEcho(msgs, second);

    expect(msgs.map((m) => m.id)).toEqual(["user-local-a", "user-local-b"]);
    // A third row with the same words belongs to nobody — both bubbles have taken theirs.
    expect(findLocalUserEcho(msgs, "ok")).toBe(-1);
  });
});

describe("a row lands on ITS OWN bubble, not on the newest one", () => {
  it("returns the index of the matching send while a later message is already on screen", () => {
    let msgs = send([], "a", "first message");
    msgs = send(msgs, "b", "second message");
    // The older message's row arrives late — the common case with two sends in flight.
    expect(findLocalUserEcho(msgs, "first message")).toBe(0);
    // What the call sites used to compute instead:
    const lastUser = msgs.length - 1 - [...msgs].reverse().findIndex((m) => m.role === "user");
    expect(lastUser, "the old 'last user message' guess pointed at the WRONG bubble").toBe(1);
  });
});

describe("what must not change", () => {
  it("a row the launcher never sent is not an echo of anything", () => {
    const msgs = send([], "a", "mine");
    expect(findLocalUserEcho(msgs, "something Claude Code injected")).toBe(-1);
    expect(isLocalUserEcho(msgs, "something Claude Code injected")).toBe(false);
  });

  it("the boolean wrapper still answers for every caller that only needs yes/no", () => {
    const msgs = send([], "a", "hello");
    expect(isLocalUserEcho(msgs, "hello")).toBe(true);
  });

  it("only bubbles the launcher painted can be claimed", () => {
    const fromTranscript = [
      { id: "user-123", role: "user" as const, contentBlocks: [{ type: "text" as const, text: "hi" }], timestamp: 1, finalized: true },
    ];
    expect(findLocalUserEcho(fromTranscript, "hi")).toBe(-1);
  });

  it("claiming is idempotent and never mutates the input", () => {
    const msgs = send([], "a", "ok");
    const once = claimLocalUserEcho(msgs, 0);
    expect(msgs[0]!.echoClaimed).toBeUndefined();
    expect(once[0]!.echoClaimed).toBe(true);
    expect(claimLocalUserEcho(once, 0)).toBe(once);
    expect(claimLocalUserEcho(once, 7)).toBe(once);
  });
});
