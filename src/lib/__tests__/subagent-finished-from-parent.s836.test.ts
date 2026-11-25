// s836 point K - REAL "finished", read from the parent transcript's task-notifications.
//
// What the owner asked ("co znaczy 4 stopped?"): four tray rows said "stopped / unknown" for
// workers that had finished cleanly in the PREVIOUS launcher process. The sidecar records no
// completion, so the silence heuristic (point E) was the only thing speaking - and silence cannot
// tell a finished worker from a killed one.
//
// The signal exists. MEASURED on this machine (71 task-notifications across the project's
// transcripts, CC 2.1.270): the parent writes a `user` record whose `origin.kind` is
// `task-notification` and whose text carries `<task-id>` + `<status>` + `<summary>`. Statuses seen:
// completed 44, failed 6, killed 5, stopped 2. Two shapes matter and both are in the fixture:
//   * one notification can name SEVERAL agents (`<task-id>` twice) - the end-of-session
//     "N background agents didn't finish" record;
//   * 39 of the 71 were background SHELL commands sharing the same envelope, recognisable only by
//     their summary ("Background command ...").
//
// Fixture: tests/fixtures/parent-task-notifications.jsonl (anonymised - paths /tmp, text lorem).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RenderedMessage } from "@/lib/claude-session";
import { finishedAgentReports, agentOutcome } from "../subagent-list";
import { subagentDot, doneGroupFor, unknownTitle, DOT_TITLE } from "../subagent-row";
import { taskNotificationIds, isAgentNotification } from "../task-notification";

const FIXTURE = resolve(__dirname, "../../../tests/fixtures/parent-task-notifications.jsonl");

function fixtureMessages(): RenderedMessage[] {
  const out: RenderedMessage[] = [];
  for (const line of readFileSync(FIXTURE, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const rec = JSON.parse(line) as {
      type?: string;
      timestamp?: string;
      message?: { content?: unknown };
    };
    if (rec.type !== "user") continue;
    const text = rec.message?.content;
    if (typeof text !== "string") continue;
    out.push({
      id: `m-${out.length}`,
      role: "user",
      contentBlocks: [{ type: "text", text }],
      timestamp: Date.parse(rec.timestamp ?? "") || 0,
      finalized: true,
    } as unknown as RenderedMessage);
  }
  return out;
}

describe("the parent transcript's task-notifications decide the tray's state", () => {
  const reports = finishedAgentReports(fixtureMessages());

  it("THE CASE: 2 completed + 1 stopped + 1 without a notification -> 2 finished, 1 stopped, 1 unknown", () => {
    const withNotification = ["aaaa1111aaaa1111a", "bbbb2222bbbb2222b", "cccc3333cccc3333c"];
    const noNotification = "dddd4444dddd4444d";
    const now = Date.UTC(2026, 8, 14, 12, 0, 0);
    const lastWrite = now - 4 * 3_600_000; // silent for four hours

    const dots = [...withNotification, noNotification].map((id) => {
      const r = reports.get(id);
      return subagentDot({
        finished: r?.outcome === "finished",
        failed: r?.outcome === "failed",
        stopped: r?.outcome === "stopped",
        lastActivityMs: lastWrite,
        now,
      });
    });
    expect(dots).toEqual(["finished", "finished", "stopped", "stale"]);
    expect(dots.map(doneGroupFor)).toEqual(["finished", "finished", "stopped", "unknown"]);
  });

  it("one notification can name SEVERAL agents - every id gets the state, not just the first", () => {
    expect(reports.get("eeee5555eeee5555e")?.outcome).toBe("stopped");
    expect(reports.get("ffff6666ffff6666f")?.outcome).toBe("stopped");
  });

  it("a background SHELL command's notification is not an agent report", () => {
    expect(reports.has("bqackwfww")).toBe(false);
    expect(isAgentNotification('Background command "x" completed (exit code 0)')).toBe(false);
    expect(isAgentNotification('Agent "x" finished')).toBe(true);
  });

  it("the id list is read in full, in order", () => {
    expect(
      taskNotificationIds("<task-notification><task-id> a </task-id><task-id>b</task-id></task-notification>"),
    ).toEqual(["a", "b"]);
  });

  it("status -> outcome, with an unknown status treated as stopped (a record EXISTS)", () => {
    expect(agentOutcome("completed")).toBe("finished");
    expect(agentOutcome("failed")).toBe("failed");
    expect(agentOutcome("stopped")).toBe("stopped");
    expect(agentOutcome("killed")).toBe("stopped");
    expect(agentOutcome("something-new")).toBe("stopped");
  });

  it("the tooltips say what each claim rests on", () => {
    expect(DOT_TITLE.stopped).toBe("stopped by the user");
    const at = Date.UTC(2026, 8, 14, 9, 30, 0);
    expect(unknownTitle(at)).toContain("no completion record - last write ");
    expect(unknownTitle(null)).toContain("unknown");
  });
});
