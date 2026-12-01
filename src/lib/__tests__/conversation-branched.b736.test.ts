// B736 (run task 16; measured on Claude Code 2.1.332, B732's probe): /branch forks the conversation and
// Claude Code goes on in the NEW session; its transcript starts with the old records (same uuids) marked
// forkedFrom: {sessionId: <old>}. The tail treated that like /clear - the pane cleared what it showed and
// said "/clear: a new conversation". Now Rust tells the two apart (pty_transcript::branched_from), continues
// in the branch with the copies skipped, and the pane keeps its view and says where the original is.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { conversationBranchedNotice, conversationClearedNotice } from "@/lib/conversation-cleared";

const TAURI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "src-tauri");

describe("B736: /branch is followed, not cleared", () => {
  it("the pane's line names the branch and where the original went", () => {
    const n = conversationBranchedNotice("b03bc5da-62d2-44f3-9a6a-4d9cca45d3f0", "c691f9bf-7adc-42fa-91f9-3618f2d2baee");
    expect(n).toBe("⎇ /branch: this pane now holds the branch c691f9bf; the conversation so far is in it. The original stays in Resume as b03bc5da.");
    expect(n).not.toMatch(/new conversation/);
    expect(conversationClearedNotice("a", "b")).toMatch(/new conversation/);
  });

  it("Rust tells a branch from a /clear by the new transcript's forkedFrom records", { timeout: 900_000 }, () => {
    const r = spawnSync("cargo", ["test", "--lib", "b736"], { cwd: TAURI, encoding: "utf8", shell: process.platform === "win32" });
    expect(`${r.stdout}\n${r.stderr}`, `${r.stdout}${r.stderr}`.slice(-2000)).toMatch(/test result: ok\. 1 passed; 0 failed/);
  });
});
