// @vitest-environment jsdom
//
// T1873 item 6 (owner s851 11:41, "what happened here?"): a worker's background `cargo test` ended
// with exit 101 and Claude Code delivered its completion to the main session; the pane drew a red
// "Subagent failed ... The agent reported no result body". A background command is not a subagent:
// one neutral row with the exit code, in both conversation styles.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Messages } from "@/components/claude/Messages";
import type { RenderedMessage } from "@/lib/claude-session";
import { backgroundCommandOf } from "@/lib/task-notification";

afterEach(cleanup);

const NOTE = [
  "<task-notification>",
  "<task-id>bjy6eddas</task-id>",
  "<output-file>C:\\tmp\\tasks\\bjy6eddas.output</output-file>",
  "<status>failed</status>",
  '<summary>Background command "Run Rust unit tests for files and pty in background" failed with exit code 101</summary>',
  "</task-notification>",
].join("\n");

const MESSAGES: RenderedMessage[] = [
  { id: "u1", role: "user", contentBlocks: [{ type: "text", text: NOTE }], timestamp: 1_000, finalized: true },
];

describe("a background command's completion", () => {
  it("reads the description, exit code and outcome off the summary", () => {
    expect(
      backgroundCommandOf('Background command "Run Rust unit tests" failed with exit code 101'),
    ).toEqual({ description: "Run Rust unit tests", exitCode: 101, outcome: "failed" });
    expect(backgroundCommandOf('Background command "x" completed (exit code 0)')).toEqual({
      description: "x",
      exitCode: 0,
      outcome: "completed",
    });
    expect(backgroundCommandOf('Background command "x" was stopped')?.outcome).toBe("stopped");
    expect(backgroundCommandOf('Agent "worker" finished')).toBeNull();
  });

  for (const style of ["new"] as const) {
    // s852 (owner 17:28): a command that ended on its OWN with a non-zero exit is red "failed" - a
    // command row, never a subagent. A stopped one is neutral (BackgroundCommandStopped.s852).
    it(`renders as a command row, not a failed subagent (${style})`, () => {
      render(<Messages messages={MESSAGES} />);
      const row = screen.getByTestId("background-command-row");
      expect(row.textContent).toContain("Background command");
      // B250 B17: the row already says "Background command"; the description's own "in background" goes
      expect(row.textContent).toContain("Background command Run Rust unit tests for files and pty");
      expect(row.textContent).not.toContain("in background");
      expect(screen.getByTestId("background-command-status").textContent).toBe("failed · exit 101");
      expect(row.textContent).not.toContain("Subagent");
      expect(row.getAttribute("data-nc-error")).toBe("true");
      expect(screen.queryByTestId("nc-subagent-report")).toBeNull();
      expect(screen.queryByTestId("task-notification-card")).toBeNull();
    });
  }
});
