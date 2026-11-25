// B250 B6 (QA run C34): Esc 400 ms after a send; Claude Code did not rewind (it answered 1..200 in
// full), but the message was still in its input line - our own submit parks it there ~350 ms before
// the Enter - and the launcher called that a rewind and took the bubble down.

import { describe, it, expect } from "vitest";
import { rewindProven, repliedAfter, SUBMIT_SETTLE_MS } from "../interrupt-restore";
import type { RenderedMessage } from "@/lib/claude-session";

const msg = (id: string, role: RenderedMessage["role"]): RenderedMessage =>
  ({ id, role, contentBlocks: [], timestamp: 0 }) as unknown as RenderedMessage;

describe("B6 a rewind needs proof", () => {
  it("our own text still waiting for its Enter is not a rewind", () => {
    expect(rewindProven({ sentAt: 0, escAt: 400, sawEmptyAfterEsc: false, replied: false })).toBe(false);
  });

  it("the line seen empty after the Esc, then holding the text again, is a rewind", () => {
    expect(rewindProven({ sentAt: 0, escAt: 400, sawEmptyAfterEsc: true, replied: false })).toBe(true);
  });

  it("a send that had settled before the Esc counts as before (B215)", () => {
    expect(rewindProven({ sentAt: 0, escAt: SUBMIT_SETTLE_MS, sawEmptyAfterEsc: false, replied: false })).toBe(true);
  });

  it("a reply to the message means no rewind happened", () => {
    expect(rewindProven({ sentAt: 0, escAt: 5000, sawEmptyAfterEsc: true, replied: true })).toBe(false);
    const list = [msg("user-local-1", "user"), msg("a1", "assistant")];
    expect(repliedAfter(list, "user-local-1")).toBe(true);
    expect(repliedAfter([msg("a0", "assistant"), msg("user-local-1", "user")], "user-local-1")).toBe(false);
  });
});
