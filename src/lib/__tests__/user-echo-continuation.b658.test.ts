// B658 (his screenshot 2026-11-26, Claude Code 2.1.332): a message with a pasted picture showed as
// two bubbles - his bubble with the picture, and a second row with the same words and the image's
// path. The message was TYPED into the terminal (no paste markers reach a ConPTY without the
// sidecar, `pty::submit_is_typed`): every newline went as `\` + Enter, and Claude Code kept those
// backslashes in its record, so the row never matched his bubble. The record's shape is verbatim
// (the words and the path mocked).
import { describe, it, expect } from "vitest";
import type { RenderedMessage } from "@/lib/claude-session";
import { findLocalUserEcho, normalizeUserEchoText } from "../message-reducers";
import { findQueuedBubble } from "../mid-turn-queue";

const PATH = "C:\\mock\\Temp\\claude-launcher-images\\clipboard-1795649159650.png";
const SENT = `Why can I not open the gamma project?\n\n${PATH}`;
const RECORD = `Why can I not open the gamma project?\\\n\\\n${PATH}`;

const bubble = (over: Partial<RenderedMessage> = {}): RenderedMessage =>
  ({
    id: "user-local-1",
    role: "user",
    contentBlocks: [{ type: "text", text: SENT }, { type: "image", dataUrl: "data:image/png;base64,AAAA", path: PATH, caption: "" }],
    timestamp: 1,
    attachmentPaths: [PATH],
    ...over,
  }) as unknown as RenderedMessage;

describe("B658 - a typed multi-line message's record joins its bubble", () => {
  it("the line-ending backslashes Claude Code kept are the transport's, not his words", () => {
    expect(normalizeUserEchoText(RECORD, [PATH])).toBe(normalizeUserEchoText(SENT, [PATH]));
    expect(normalizeUserEchoText("one\\\ntwo")).toBe("one two");
  });

  it("the record finds his bubble (one bubble, not two)", () => {
    expect(findLocalUserEcho([bubble()], RECORD)).toBe(0);
  });

  it("a message sent mid-turn is found in the tray by the same record", () => {
    expect(findQueuedBubble([bubble({ id: "queued-1", midTurn: "queued" } as Partial<RenderedMessage>)], RECORD)).toBe(0);
  });

  it("a backslash inside a line is his and stays", () => {
    expect(normalizeUserEchoText("a\\b")).toBe("a\\b");
  });
});
