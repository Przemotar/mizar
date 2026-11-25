// T1764 (card L19) — the live reply mirror, driven by the REAL screens it was built from.
//
// The fixtures under `tui-fixtures/stream-reply-*` are frames of one measured session (CC 2.1.274,
// the audit instance, raw PTY bytes tapped with LC_PTY_RAW_DUMP and replayed through
// @xterm/headless at the launcher's own 200x50 grid). `tui-drift.test.ts` holds the recognition
// contract for each of them; this file holds the edges a fixture cannot show: an empty screen, a
// tool call wearing the same bullet, a reply that has not started, and the swap predicate.
//
// FAILS BEFORE: `extractLiveReply` did not exist and the pane showed a spinner until the whole
// block landed in the transcript.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { extractLiveReply, replyLandedInTranscript } from "@/lib/pty-reply";

const FIXTURES = join(__dirname, "..", "tui-fixtures");
const screen = (name: string) =>
  parseFixtureFile(readFileSync(join(FIXTURES, name), "utf8"), name).lines;

describe("extractLiveReply — on the measured screens", () => {
  it("THE CASE: an unfinished reply is readable before any transcript row exists", () => {
    const text = extractLiveReply(screen("stream-reply-inflight-2.1.274.txt"));
    expect(text).toMatch(/^The sea is salty because/);
    expect(text!.split("\n")).toHaveLength(2); // two of four lines were painted at that frame
  });

  it("the block grows line by line, and the later frame carries the earlier one", () => {
    const early = extractLiveReply(screen("stream-reply-inflight-2.1.274.txt"))!;
    const late = extractLiveReply(screen("stream-reply-done-2.1.274.txt"))!;
    expect(late.startsWith(early.split("\n")[0]!)).toBe(true);
    expect(late.split("\n").length).toBeGreaterThan(early.split("\n").length);
  });

  it("a code block keeps its blank separator and its indentation", () => {
    const lines = extractLiveReply(screen("stream-reply-code-2.1.274.txt"))!.split("\n");
    expect(lines[1]).toBe("");
    expect(lines[2]).toBe("def reverse_string(s):");
    expect(lines[3]).toBe("    return s[::-1]");
  });

  it("the thinking summary is never mirrored as the reply", () => {
    expect(extractLiveReply(screen("stream-reply-thinking-2.1.274.txt"))).toBeNull();
  });
});

describe("extractLiveReply — the edges no fixture shows", () => {
  it("an empty screen yields nothing", () => {
    expect(extractLiveReply([])).toBeNull();
    expect(extractLiveReply(["", "", ""])).toBeNull();
  });

  it("a tool call wears the same bullet and is not a reply", () => {
    expect(extractLiveReply(["❯ do it", "", "⏺ Read(src/App.tsx)", "  ⎿  Read 40 lines"])).toBeNull();
    expect(extractLiveReply(["❯ do it", "", "⏺ Bash(pnpm vitest run)"])).toBeNull();
  });

  it("a reply from the PREVIOUS turn is not mirrored into this one", () => {
    // The old answer is still on screen above the new prompt; the new turn has printed nothing.
    const lines = [
      "⏺ The previous answer, still on screen.",
      "",
      "✻ Worked for 4s · done 3:59 PM",
      "",
      "❯ the next question",
      "",
      "✻ Mustering… (2s · ↓ 40 tokens)",
    ];
    expect(extractLiveReply(lines)).toBeNull();
  });

  it("stops at the spinner row and at a tool-result row", () => {
    const lines = [
      "❯ q",
      "",
      "⏺ First line of the answer.",
      "  second line of the answer.",
      "",
      "✻ Mustering… (3s)",
      "  ⎿  Tip: Use /feedback to help us improve!",
    ];
    expect(extractLiveReply(lines)).toBe("First line of the answer.\nsecond line of the answer.");
  });
});

describe("replyLandedInTranscript — when the fragment must disappear", () => {
  const fragment =
    "The sea is salty because water continuously erodes rocks and minerals on land, dissolving salts";

  it("THE CASE: the transcript row carries this text, so the fragment is replaced", () => {
    const transcriptText =
      "The sea is salty because water continuously erodes rocks and minerals on land, dissolving " +
      "salts like sodium and chloride that get carried to the ocean by rivers and streams.";
    expect(replyLandedInTranscript(fragment, transcriptText)).toBe(true);
  });

  it("a DIFFERENT last message does not retire the fragment", () => {
    expect(replyLandedInTranscript(fragment, "Checking the repository state.")).toBe(false);
  });

  it("nothing on either side is not a match", () => {
    expect(replyLandedInTranscript(null, "anything")).toBe(false);
    expect(replyLandedInTranscript(fragment, null)).toBe(false);
    expect(replyLandedInTranscript("tiny", "tiny")).toBe(false); // too short to be evidence
  });
});
