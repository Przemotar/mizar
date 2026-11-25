// T1746 item 7 (s832): the agent wrote `~/.claude/projects/<katalog>/<uuid>` as an EXAMPLE of a
// path shape; the Markdown linkifier turned it into a file link and the drawer answered
// "file not found". The tool invented a broken affordance out of prose. A path that contains a
// placeholder segment is a description, not a file.

import { describe, it, expect } from "vitest";
import { isPlaceholderPath } from "@/components/claude/Markdown";

describe("isPlaceholderPath (T1746 item 7)", () => {
  it("rejects the exact path from the user's report", () => {
    expect(isPlaceholderPath("~/.claude/projects/<katalog>/<uuid>")).toBe(true);
  });

  it("rejects any angle-bracket placeholder segment", () => {
    expect(isPlaceholderPath("tools/<tool>/SKILL.md")).toBe(true);
    expect(isPlaceholderPath("sessions/<id>.jsonl")).toBe(true);
  });

  it("rejects an ellipsis, literal or typographic", () => {
    expect(isPlaceholderPath("tools/claude-launcher/.../file.ts")).toBe(true);
    expect(isPlaceholderPath("tools/claude-launcher/…/file.ts")).toBe(true);
  });

  it("accepts a REAL path — the affordance must not be lost for genuine files", () => {
    expect(isPlaceholderPath("tools/claude-launcher/src/lib/format-bytes.ts")).toBe(false);
    expect(isPlaceholderPath("src/lib.rs")).toBe(false);
    expect(isPlaceholderPath("library/patterns/")).toBe(false);
    // a real file whose name merely contains a dash or dots between segments
    expect(isPlaceholderPath("notes/dev-environment/shell-and-disk.md")).toBe(false);
  });
});
