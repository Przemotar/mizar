import { describe, it, expect } from "vitest";
import { ambiguousCandidates } from "@/components/files/FileDrawer";

// s842 obs 26: the drawer must tell the two answers apart — "nothing matched" (an error the
// operator reads) and "several matched" (a choice only he can make).
describe("obs 26 — the ambiguous-name picker reads the backend's class, not its prose", () => {
  it("lists the candidates of a FILE_AMBIGUOUS answer", () => {
    const err =
      "FILE_AMBIGUOUS: SKILL.md\n2 files in the project carry this name:\n" +
      "  - /p/skills/alpha/SKILL.md\n  - /p/skills/beta/SKILL.md";
    expect(ambiguousCandidates(err)).toEqual([
      "/p/skills/alpha/SKILL.md",
      "/p/skills/beta/SKILL.md",
    ]);
  });

  it("leaves every other error alone — a miss must still read as a miss", () => {
    expect(ambiguousCandidates("FILE_NOT_FOUND: ops.md\nTried:\n  - /p/ops.md")).toBeNull();
    expect(ambiguousCandidates("read /p/x.md: permission denied")).toBeNull();
    expect(ambiguousCandidates("")).toBeNull();
  });

  it("refuses to call one candidate a choice", () => {
    expect(
      ambiguousCandidates("FILE_AMBIGUOUS: x.md\n1 files in the project carry this name:\n  - /p/x.md"),
    ).toBeNull();
  });
});
