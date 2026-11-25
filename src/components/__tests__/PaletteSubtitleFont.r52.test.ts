// R52: palette subtitles that describe are body text; paths keep the mono face of data.
import { describe, it, expect } from "vitest";
import { subtitleIsPath } from "../command-palette/CommandPalette";

describe("R52 - which palette subtitle is data", () => {
  it("paths are data", () => {
    expect(subtitleIsPath("C:/mock/alpha")).toBe(true);
    expect(subtitleIsPath("projects/workspace")).toBe(true);
  });
  it("descriptions are prose", () => {
    expect(subtitleIsPath("Close the active pane")).toBe(false);
    expect(subtitleIsPath("Claude Code binary, version, config, projects — why isn't it working?")).toBe(false);
    expect(subtitleIsPath("Per-project notes · auto-save")).toBe(false);
    expect(subtitleIsPath("5h + 7d window, verdict on \"safe to continue?\"")).toBe(false);
  });
});
