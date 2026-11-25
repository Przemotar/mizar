// B77 (owner report 2026-10-06 20:12) - a file pasted into the composer, then sent: the pane
// showed TWO bubbles, one with the maintainer's words, one with the maintainer's words plus the file's path.
//
// The composer appends the chip paths to the message (`\n\n<path>`) and paints its bubble without
// them; Claude Code's row carries the whole text. The row was compared with the bubble without
// the paths the bubble remembers, and only `ATTACHMENT_PATH` (pictures and a few text types) was
// stripped - a `.rar`, a folder or a path with a space stayed, so the two never matched.

import { describe, expect, it } from "vitest";
import { appendLocalUserEcho, findLocalUserEcho } from "./message-reducers";

const RAR = "D:\\Downloads\\beta - build 3 (v150).rar";
const FOLDER = "D:\\work\\gamma";

const sent = (text: string, paths: string[]) =>
  appendLocalUserEcho([], {
    id: "user-local-1",
    text,
    timestamp: Date.now(),
    attachmentPaths: paths,
  });

describe("a sent file the composer attached", () => {
  it("a .rar path with spaces: Claude Code's row finds the composer's bubble", () => {
    const msgs = sent("I have version 1.150", [RAR]);
    expect(findLocalUserEcho(msgs, `I have version 1.150\n\n${RAR}`)).toBe(0);
  });

  it("a folder (no extension) finds its bubble too", () => {
    const msgs = sent("look here", [FOLDER]);
    expect(findLocalUserEcho(msgs, `look here\n\n${FOLDER}`)).toBe(0);
  });

  it("two files on one line, as the composer joins them", () => {
    const msgs = sent("both", [RAR, FOLDER]);
    expect(findLocalUserEcho(msgs, `both\n\n${RAR} ${FOLDER}`)).toBe(0);
  });

  it("a file sent with no words: the wordless row is that bubble's", () => {
    const msgs = sent("", [RAR]);
    expect(findLocalUserEcho(msgs, RAR)).toBe(0);
  });

  it("a different message does not match just because both carry the file", () => {
    const msgs = sent("I have version 1.150", [RAR]);
    expect(findLocalUserEcho(msgs, `something else\n\n${RAR}`)).toBe(-1);
  });
});
