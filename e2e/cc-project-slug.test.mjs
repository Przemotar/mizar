// FAILS BEFORE (s850): the probes built the slug with `.replace(/[/.]/g, "-")`, so on Windows the
// acceptance recipe looked for `~/.claude/projects/C:\Users\...` and reported "transcript directory
// never appeared" for a session that had answered.
import { describe, it, expect } from "vitest";
import { ccProjectSlug } from "./cc-project-slug.mjs";

describe("ccProjectSlug", () => {
  it("matches the directory Claude Code created on Windows", () => {
    expect(ccProjectSlug("C:\\Users\\u\\.claude-launcher\\accept-project-41800")).toBe(
      "C--Users-u--claude-launcher-accept-project-41800",
    );
  });
  it("keeps the POSIX shape", () => {
    expect(ccProjectSlug("/Users/u/.claude-launcher/accept-1")).toBe("-Users-u--claude-launcher-accept-1");
  });
});
