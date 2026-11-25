import { describe, expect, it } from "vitest";
import {
  countNotes,
  parseReleaseNotes,
  releaseDate,
  topHeadlines,
} from "../release-notes";

const NOTES = `### Added
- **A status API for other local apps**: \`GET /api/v1/sessions\` says what each pane is
  doing - a stream deck key can drive it (B138).
- **Every pane shows its agent**: the agent's colour along the top of the header (B134).

### Fixed
- **A multi-line message stayed unsent** in Claude Code's composer (B130, B131(c)).
- Plain line without bold`;

describe("B143 release notes for the update views", () => {
  it("splits the changelog section into titled sections of headline + detail", () => {
    const s = parseReleaseNotes(NOTES);
    expect(s.map((x) => x.title)).toEqual(["Added", "Fixed"]);
    expect(s[0].items[0]).toEqual({
      headline: "A status API for other local apps",
      detail:
        "`GET /api/v1/sessions` says what each pane is doing - a stream deck key can drive it.",
      joiner: ": ",
    });
    expect(s[1].items.map((i) => i.headline)).toEqual([
      "A multi-line message stayed unsent",
      "Plain line without bold",
    ]);
  });

  it("drops the backlog ids a user cannot read", () => {
    const all = parseReleaseNotes(NOTES).flatMap((s) =>
      s.items.map((i) => i.headline + i.detail),
    );
    expect(all.join(" ")).not.toMatch(/\bB1\d\d\b/);
  });

  it("gives the first headlines across sections and a count", () => {
    const s = parseReleaseNotes(NOTES);
    expect(topHeadlines(s, 3)).toHaveLength(3);
    expect(countNotes(s)).toBe(4);
  });

  it("says nothing for empty notes and keeps untitled text", () => {
    expect(parseReleaseNotes(null)).toEqual([]);
    expect(parseReleaseNotes("   ")).toEqual([]);
    expect(parseReleaseNotes("Fixes")).toEqual([
      { title: "", items: [{ headline: "Fixes", detail: "", joiner: " " }] },
    ]);
  });

  it("reads the feed's date, and refuses a broken one", () => {
    expect(releaseDate("2026-10-13T08:00:00Z")).toBe("13 Oct 2026");
    expect(releaseDate("nonsense")).toBeNull();
    expect(releaseDate(null)).toBeNull();
  });
});
