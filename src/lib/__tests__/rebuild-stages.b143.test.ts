import { describe, expect, it } from "vitest";
import { codeRuns, explainBuildFailure, splitCommit, stageOfStep } from "../rebuild-stages";

describe("B143 rebuild stages", () => {
  it("maps every step the backend sends to its stage", () => {
    expect(stageOfStep("git pull --ff-only origin main")).toBe(0);
    expect(
      stageOfStep("/opt/homebrew/bin/pnpm install --frozen-lockfile"),
    ).toBe(1);
    expect(stageOfStep("C:\\pnpm\\pnpm.cmd build")).toBe(2);
    expect(
      stageOfStep("/opt/homebrew/bin/pnpm tauri build --bundles app"),
    ).toBe(3);
    expect(stageOfStep("pnpm tauri build --no-bundle")).toBe(3);
    expect(
      stageOfStep(
        "moving the running binaries aside so the build can write new ones",
      ),
    ).toBe(3);
    expect(stageOfStep("")).toBe(-1);
  });
});

describe("B143 a failed build says what happened first", () => {
  it("the missing signing key (the 2026-10-13 macOS report)", () => {
    const f = explainBuildFailure("`pnpm tauri build --bundles app` exited 1", [
      "A public key has been found, but no private key. Make sure to set `TAURI_SIGNING_PRIVATE_KEY` environment variable.",
    ]);
    expect(f.title).toMatch(/signing key/);
  });

  it("a refused pull, a lock, a TypeScript and a Rust error each get their own sentence", () => {
    expect(
      explainBuildFailure("git refused to fast-forward main (2 commits)", [])
        .title,
    ).toMatch(/could not be pulled/);
    expect(
      explainBuildFailure("rename failed: Access is denied. (os error 5)", [])
        .title,
    ).toMatch(/locked/);
    expect(
      explainBuildFailure("exited 2", [
        "src/a.ts(3,1): error TS2304: Cannot find name 'x'.",
      ]).title,
    ).toMatch(/TypeScript/);
    expect(
      explainBuildFailure("exited 101", ["error[E0425]: cannot find value `x`"])
        .title,
    ).toMatch(/Rust/);
  });

  it("anything else still gets a sentence and points at the log", () => {
    expect(explainBuildFailure("exited 1", ["something odd"]).hint).toMatch(
      /Open build log/,
    );
  });
});

describe("B200 a link failure is not a code error", () => {
  it("the exe deleted under the running app gets its own sentence, ahead of 'locked'", () => {
    const f = explainBuildFailure(
      "the running app's file /opt/app/claude-launcher.exe cannot be opened (Access is denied. (os error 5)): it was most likely removed while the app runs (for example by `cargo clean`). Close the app, open it again, then update. Nothing was built or changed.",
      [],
    );
    expect(f.title).toMatch(/removed while it runs/);
  });

  it("LNK1104 behind 'could not compile' reads as a locked file", () => {
    const f = explainBuildFailure("`pnpm tauri build --no-bundle` exited 1", [
      "LINK : fatal error LNK1104: cannot open file '/opt/app/target/release/claude-launcher.exe'",
      "error: could not compile `claude-launcher` (bin \"claude-launcher\") due to 1 previous error",
    ]);
    expect(f.title).toMatch(/locked/);
  });
});

describe("B236 (F27) the failure's words", () => {
  it("the signing-key headline is short enough for one line", () => {
    const f = explainBuildFailure("x", ["A public key has been found, but no private key."]);
    expect(f.title).toMatch(/signing key/);
    expect(f.title.length).toBeLessThanOrEqual(64);
  });

  it("a backticked command is a code run, the backticks gone; an unpaired one stays text", () => {
    expect(codeRuns("`pnpm tauri build --bundles app` exited 1")).toEqual([
      { code: true, text: "pnpm tauri build --bundles app" },
      { code: false, text: " exited 1" },
    ]);
    expect(codeRuns("no code here")).toEqual([{ code: false, text: "no code here" }]);
    expect(codeRuns("a ` alone")).toEqual([{ code: false, text: "a ` alone" }]);
  });

  it("a oneline commit splits into its hash and its message", () => {
    expect(splitCommit("910f742 sidebar: a code comment")).toEqual({ hash: "910f742", message: "sidebar: a code comment" });
    expect(splitCommit("not a commit line")).toEqual({ hash: null, message: "not a commit line" });
  });
});
