// B277: `pnpm release:cut` - the version in four files, the CHANGELOG section with its rollback, and
// the DONE lines moved to the archive.
import { describe, it, expect } from "vitest";
import { bumpVersion, archiveDone, betaChangelog, changelogWith, isBeta, isReleaseVersion, promotionProblem, unreleasedNotes } from "../release-cut.mjs";

describe("bumpVersion", () => {
  const files = {
    "package.json": '{\n  "name": "x",\n  "version": "0.1.69",\n}',
    "tauri.conf.json": '{\n  "version": "0.1.69"\n}',
    "Cargo.toml": '[package]\nname = "claude-launcher"\nversion = "0.1.69"\n[dependencies]\nfoo = { version = "0.1.69" }',
    "Cargo.lock": '[[package]]\nname = "claude-launcher"\nversion = "0.1.69"\n\n[[package]]\nname = "other"\nversion = "0.1.69"',
  };
  it("changes the app's version and nothing else", () => {
    const out = bumpVersion(files, "0.1.69", "0.1.70");
    expect(out["package.json"]).toContain('"version": "0.1.70"');
    expect(out["Cargo.toml"]).toContain('version = "0.1.70"\n[dependencies]\nfoo = { version = "0.1.69" }');
    expect(out["Cargo.lock"]).toContain('name = "claude-launcher"\nversion = "0.1.70"');
    expect(out["Cargo.lock"]).toContain('name = "other"\nversion = "0.1.69"');
  });
  it("refuses when a file does not carry the old version", () => {
    expect(() => bumpVersion({ ...files, "tauri.conf.json": "{}" }, "0.1.69", "0.1.70")).toThrow(/tauri.conf.json/);
  });
});

describe("archiveDone", () => {
  const known = [
    "## Backlog",
    "- 2026-10-22 · B1 · **DONE (next release)**: a fix",
    "  - 2026-10-22 · B1 · a sub-line",
    "- 2026-10-22 · B2 · still open",
  ].join("\n");
  const done = "# Known issues - done\n\nintro\n\n## Released in 0.1.69 (2026-10-21)\n\n- old";
  it("moves the DONE lines with their sub-lines and names the release", () => {
    const r = archiveDone(known, done, "0.1.70", "2026-10-22");
    expect(r.moved).toBe(2);
    expect(r.known).toBe("## Backlog\n- 2026-10-22 · B2 · still open");
    expect(r.done).toContain("## Released in 0.1.70 (2026-10-22)\n\n- 2026-10-22 · B1 · **DONE (0.1.70)**: a fix\n  - 2026-10-22 · B1 · a sub-line\n\n## Released in 0.1.69");
  });
  it("a variant marker moves too, and a blank line inside an entry does not cut its tail off", () => {
    const k = ["## Backlog", "- 2026-10-22 · B275 · **DONE on Windows (next release)**: head", "", "  continued after a blank line", "- 2026-10-22 · B9 · open"].join("\n");
    const r = archiveDone(k, done, "0.1.70", "2026-10-22");
    expect(r.moved).toBe(3);
    expect(r.known).toBe("## Backlog\n- 2026-10-22 · B9 · open");
    expect(r.done).toContain("**DONE on Windows (0.1.70)**: head\n\n  continued after a blank line");
  });
  it("leaves both files alone when nothing is done", () => {
    const r = archiveDone("- open", done, "0.1.70", "2026-10-22");
    expect(r).toEqual({ known: "- open", done, moved: 0 });
  });
});

describe("changelogWith", () => {
  it("puts the new section above the newest one, with the rollback line", () => {
    const out = changelogWith("# Changelog\n\nintro\n\n## [0.1.69] - x\n", {
      version: "0.1.70",
      date: "2026-10-22",
      title: "a title",
      previousTag: "v0.1.69",
      notes: "### Fixed\n- one\n",
    });
    expect(out).toContain("## [0.1.70] - 2026-10-22 (a title)\n\nRollback: v0.1.69 - an installed copy");
    expect(out.indexOf("## [0.1.70]")).toBeLessThan(out.indexOf("## [0.1.69]"));
  });
});

// B302 (the 0.1.72 cut put the release ABOVE § Unreleased and left its notes twice).
describe("B302 - § Unreleased is folded into the release", () => {
  const ROLLBACK = "Rollback: v0.1.71 - an installed copy goes back by installing that release's installer (CONTRIBUTING.md § Release updates).";
  const log = [
    "# Changelog",
    "",
    "## [Unreleased] - fold into the next release's notes",
    "",
    "### Fixed",
    "- one",
    "- two",
    "",
    "## [0.1.71] - x",
    "",
    "old",
    "",
  ].join("\n");
  const opts = { version: "0.1.72", date: "2026-10-23", title: "a title", previousTag: "v0.1.71" };

  it("reads the notes written under § Unreleased", () => {
    expect(unreleasedNotes(log)).toBe("### Fixed\n- one\n- two");
    expect(unreleasedNotes("# Changelog\n\n## [0.1.71] - x\n")).toBe("");
    expect(unreleasedNotes("# Changelog\n\n## [Unreleased]\n\n## [0.1.71] - x\n")).toBe("");
  });

  it("puts the release under the emptied heading, once, above the previous one", () => {
    const out = changelogWith(log, { ...opts, notes: unreleasedNotes(log) });
    expect(out).toBe(
      [
        "# Changelog",
        "",
        "## [Unreleased] - fold into the next release's notes",
        "",
        "## [0.1.72] - 2026-10-23 (a title)",
        "",
        ROLLBACK,
        "",
        "### Fixed",
        "- one",
        "- two",
        "",
        "## [0.1.71] - x",
        "",
        "old",
        "",
      ].join("\n"),
    );
  });

  it("a § Unreleased at the end of the file folds too", () => {
    const out = changelogWith("# Changelog\n\n## [Unreleased]\n\n- one\n", { ...opts, notes: "- one" });
    expect(out).toBe(`# Changelog\n\n## [Unreleased]\n\n## [0.1.72] - 2026-10-23 (a title)\n\n${ROLLBACK}\n\n- one\n\n`);
  });
});

describe("isReleaseVersion (B594)", () => {
  it("takes x.y.z and a release candidate x.y.z-rc.N, and a candidate bumps to the release", () => {
    expect(["0.1.99", "0.2.0-rc.1", "0.2.0-rc.12"].every(isReleaseVersion)).toBe(true);
    expect(["0.2", "v0.2.0", "0.2.0-beta", "0.2.0-rc", "0.2.0-rc.1 ", undefined].some(isReleaseVersion)).toBe(false);
    const files = {
      "package.json": '{ "version": "0.2.0-rc.1" }',
      "tauri.conf.json": '{ "version": "0.2.0-rc.1" }',
      "Cargo.toml": '[package]\nversion = "0.2.0-rc.1"',
      "Cargo.lock": 'name = "claude-launcher"\nversion = "0.2.0-rc.1"',
    };
    expect(bumpVersion(files, "0.2.0-rc.1", "0.2.0")["Cargo.lock"]).toContain('version = "0.2.0"');
  });
});

// B630 (E19: B630 as its line says): the opt-in beta feed, and a stable that is a build a beta ran.
describe("B630 betas and the promotion to stable", () => {
  it("takes a beta x.y.z-beta.N", () => {
    expect(isReleaseVersion("0.2.1-beta.3") && isBeta("0.2.1-beta.3")).toBe(true);
    expect(isBeta("0.2.1") || isBeta("0.2.1-rc.1")).toBe(false);
  });

  it("a version with no beta is cut as before (0.2.0 itself)", () => {
    expect(promotionProblem({ version: "0.2.0", tags: ["v0.2.0-rc.3"], fromBeta: null, changed: [] })).toBeNull();
  });

  it("a version with betas is promoted from the newest, with the same code", () => {
    const tags = ["v0.2.0", "v0.2.1-beta.1", "v0.2.1-beta.2", "v0.2.1-beta.10"];
    expect(promotionProblem({ version: "0.2.1", tags, fromBeta: null, changed: [] })).toMatch(/v0\.2\.1-beta\.10 exists/);
    expect(promotionProblem({ version: "0.2.1", tags, fromBeta: "v0.2.1-beta.2", changed: [] })).toMatch(/not the newest beta/);
    const releaseOnly = ["package.json", "src-tauri/tauri.conf.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "CHANGELOG.md", "KNOWN_ISSUES.md", "docs/x.md", ".tool/state.json"];
    expect(promotionProblem({ version: "0.2.1", tags, fromBeta: "v0.2.1-beta.10", changed: releaseOnly })).toBeNull();
    expect(promotionProblem({ version: "0.2.1", tags, fromBeta: "v0.2.1-beta.10", changed: ["src/App.tsx", "CHANGELOG.md"] })).toMatch(/code differs .*src\/App\.tsx/);
  });

  it("a beta's CHANGELOG section copies § Unreleased, which keeps its notes for the stable", () => {
    const log = "# Changelog\n\n## [Unreleased] - notes\n\n- A fix\n\n## [0.2.0] - 2026-11-30 (x)\n\nold\n";
    const out = betaChangelog(log, { version: "0.2.1-beta.1", date: "2026-12-02", title: "first beta", previousTag: "v0.2.0", notes: unreleasedNotes(log) });
    expect(unreleasedNotes(out)).toBe("- A fix");
    expect(out).toMatch(/## \[0\.2\.1-beta\.1\] - 2026-12-02 \(beta: first beta\)\n\nRollback: v0\.2\.0[^\n]*\n\n- A fix\n\n## \[0\.2\.0\]/);
  });
});
