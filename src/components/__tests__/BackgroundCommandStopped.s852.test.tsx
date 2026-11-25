// @vitest-environment jsdom
//
// Owner s852 17:28 (screenshot): "Subagent failed - Background command "Serve B build locally" failed
// with exit code 1" when a subagent STOPPED its own preview server at the end of its work. Two
// defects: a background command labelled as a subagent, and a stop drawn as a failure.
// Shapes MEASURED in this machine's transcripts: `<status>killed|stopped|failed</status>`; summaries
// `... failed with exit code 1|143`, `... was stopped`, and (status stopped) "No completion record
// was found for this background shell command ..." - which does not start with "Background
// command" and so was taken for an agent. A stop the session asked for is a `TaskStop` tool_use
// with `{"task_id": ...}` before the notification.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Messages } from "@/components/claude/Messages";
import type { RenderedMessage } from "@/lib/claude-session";
import { backgroundCommandOf, isAgentNotification } from "@/lib/task-notification";

afterEach(cleanup);

const note = (id: string, status: string, summary: string) =>
  [
    "<task-notification>",
    `<task-id>${id}</task-id>`,
    `<output-file>C:\\tmp\\tasks\\${id}.output</output-file>`,
    `<status>${status}</status>`,
    `<summary>${summary}</summary>`,
    "</task-notification>",
  ].join("\n");

const user = (id: string, text: string, t: number): RenderedMessage => ({
  id,
  role: "user",
  contentBlocks: [{ type: "text", text }],
  timestamp: t,
  finalized: true,
});
const stop = (taskId: string): RenderedMessage => ({
  id: `a-${taskId}`,
  role: "assistant",
  contentBlocks: [{ type: "tool_use", toolUseId: `toolu_${taskId}`, toolName: "TaskStop", input: { task_id: taskId } }],
  timestamp: 900,
  finalized: true,
});

const SERVE = 'Background command "Serve B build locally" failed with exit code 1';
const NO_RECORD =
  "No completion record was found for this background shell command from the previous session. It may have been stopped (via the UI, Monitor timeout, or agent teardown — these leave no transcript marker), or it may have been running when the previous Claude Code process exited.";

describe("a stopped background command is 'stopped', never a failed subagent", () => {
  it("reads stop evidence: status killed/stopped, a signal exit, or the session's own TaskStop", () => {
    expect(backgroundCommandOf(SERVE, { status: "killed" })?.outcome).toBe("stopped");
    expect(backgroundCommandOf('Background command "x" failed with exit code 143')?.outcome).toBe("stopped");
    expect(backgroundCommandOf(SERVE, { stopRequested: true })?.outcome).toBe("stopped");
    expect(backgroundCommandOf(SERVE)?.outcome).toBe("failed");
    expect(isAgentNotification(NO_RECORD)).toBe(false);
    expect(backgroundCommandOf(NO_RECORD, { status: "stopped" })).toMatchObject({ outcome: "stopped", exitCode: null });
  });

  for (const style of ["new"] as const) {
    it(`TaskStop then "failed with exit code 1": a neutral 'stopped' command row (${style})`, () => {
      render(<Messages messages={[stop("bserve1"), user("n1", note("bserve1", "failed", SERVE), 1_000)]} />);
      const row = screen.getByTestId("background-command-row");
      expect(row.textContent).not.toContain("Subagent");
      expect(screen.getByTestId("background-command-status").textContent).toBe("stopped · exit 1");
      expect(row.getAttribute("data-outcome")).toBe("stopped");
      expect(row.getAttribute("data-nc-error")).toBeNull();
    });

    it(`status stopped with the no-record summary is a command row, not a subagent (${style})`, () => {
      render(<Messages messages={[user("n2", note("bold9", "stopped", NO_RECORD), 1_000)]} />);
      expect(screen.getByTestId("background-command-row").getAttribute("data-outcome")).toBe("stopped");
      expect(screen.queryByTestId("nc-subagent-report")).toBeNull();
      expect(screen.queryByTestId("task-notification-card")).toBeNull();
    });

    it(`a command that failed on its own is red 'failed' (${style})`, () => {
      render(<Messages messages={[user("n3", note("bserve2", "failed", SERVE), 1_000)]} />);
      const row = screen.getByTestId("background-command-row");
      expect(screen.getByTestId("background-command-status").textContent).toBe("failed · exit 1");
      expect(row.getAttribute("data-nc-error")).toBe("true");
      expect(row.textContent).not.toContain("Subagent");
    });
  }
});
