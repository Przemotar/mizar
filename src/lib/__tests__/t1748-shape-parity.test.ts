// T1748 (s832) — the shapes that now carry information to the screen.
//
// Every fixture is a RECORD MEASURED in the s832 transcript (CC 2.1.270); counts in the comments
// are the occurrences in that file.

import { describe, it, expect } from "vitest";
import { parseQueuedMessage, MID_TURN_LABEL } from "@/lib/queue-operation";
import {
  parseTaskNotification,
  isTaskNotificationText,
  usageLine,
  formatDuration,
  formatTokens,
  findDispatch,
} from "@/lib/task-notification";
import { taskNotificationGroups, collectDispatches } from "@/lib/task-notification-groups";
import {
  parseAppliedPatch,
  userModifiedAfterEdit,
  bashRunNotes,
  agentDispatchResult,
  hookSummary,
  hunksToTexts,
} from "@/lib/tool-result-extras";
import { toolReferenceNames } from "@/lib/tool-result-content";
import type { RenderedMessage } from "@/lib/claude-session";

// ---------------------------------------------------------------------------
// the user's mid-turn messages (39 enqueues in the s832 transcript)
// ---------------------------------------------------------------------------
describe("mid-turn messages — the 13 bubbles that never appeared", () => {
  const ENQUEUE = {
    type: "queue-operation",
    operation: "enqueue",
    timestamp: "2026-09-13T13:15:20.646Z",
    sessionId: "e6274133-7b11-46de-a75e-cc913844af9b",
    content: "one more thing while you work",
  };

  it("becomes his message, with the moment he SENT it", () => {
    const queued = parseQueuedMessage(ENQUEUE)!;
    expect(queued.text).toBe("one more thing while you work");
    expect(queued.timestamp).toBe(Date.parse("2026-09-13T13:15:20.646Z"));
    expect(MID_TURN_LABEL).toBe("sent mid-turn");
  });

  it("ignores the operations that are NOT something he said", () => {
    // `dequeue` = the queued message being delivered (its user row renders it);
    // `remove` = withdrawn before it was ever sent.
    expect(parseQueuedMessage({ ...ENQUEUE, operation: "dequeue" })).toBeNull();
    expect(parseQueuedMessage({ ...ENQUEUE, operation: "remove", reason: "cleared" })).toBeNull();
    expect(parseQueuedMessage({ ...ENQUEUE, content: "   " })).toBeNull();
    expect(parseQueuedMessage(null)).toBeNull();
  });

  it("a missing timestamp is null, not 'now'", () => {
    const { timestamp } = parseQueuedMessage({ ...ENQUEUE, timestamp: undefined })!;
    expect(timestamp).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// the subagent report card (4 notifications in the s832 transcript)
// ---------------------------------------------------------------------------
const NOTIFICATION = `<task-notification>
<task-id>a8bba541636933f7c</task-id>
<tool-use-id>toolu_01EjjbZhyVjr65SJ1sZoyKMn</tool-use-id>
<output-file>/tmp/tasks/a8bba541636933f7c.output</output-file>
<status>completed</status>
<summary>Agent "Fix launcher PATH order" finished</summary>
<note>A task-notification fires each time this agent stops.</note>
<result>**Outcome: done.**

## What changed
- one thing
- another</result>
<usage><subagent_tokens>111016</subagent_tokens><tool_uses>66</tool_uses><duration_ms>704613</duration_ms></usage>
</task-notification>`;

describe("subagent report card (item 4a)", () => {
  it("reads every tag, with the Markdown body intact", () => {
    const n = parseTaskNotification(NOTIFICATION)!;
    expect(n.taskId).toBe("a8bba541636933f7c");
    expect(n.toolUseId).toBe("toolu_01EjjbZhyVjr65SJ1sZoyKMn");
    expect(n.status).toBe("completed");
    expect(n.outputFile).toBe("/tmp/tasks/a8bba541636933f7c.output");
    expect(n.result).toContain("**Outcome: done.**");
    expect(n.result).toContain("## What changed");
    expect(n.usage).toEqual({ tokens: 111016, toolUses: 66, durationMs: 704613 });
  });

  it("formats the stats line from the figures that are present, and only those", () => {
    expect(usageLine({ tokens: 111016, toolUses: 66, durationMs: 704613 })).toBe(
      "111.0k tokens · 66 tool uses · 11m 45s",
    );
    expect(usageLine({ tokens: null, toolUses: 1, durationMs: null })).toBe("1 tool use");
    expect(usageLine({ tokens: null, toolUses: null, durationMs: null })).toBeNull();
    expect(formatDuration(null)).toBeNull();
    expect(formatTokens(null)).toBeNull();
    expect(formatDuration(45_000)).toBe("45s");
  });

  it("a notification with no <result> is a real answer, not a parse failure", () => {
    // 1 of the 4 measured notifications carried no result body.
    const n = parseTaskNotification("<task-notification><task-id>x</task-id><status>stopped</status></task-notification>")!;
    expect(n.result).toBeNull();
    expect(n.status).toBe("stopped");
  });

  it("does not fire on ordinary prose that mentions the format", () => {
    expect(isTaskNotificationText("we render <task-notification> blobs now")).toBe(false);
    expect(parseTaskNotification("hello")).toBeNull();
  });

  it("joins to the dispatch on task-id == the Agent result's agentId", () => {
    const n = parseTaskNotification(NOTIFICATION)!;
    const dispatch = findDispatch(n, [
      {
        toolUseId: "toolu_other",
        input: { description: "someone else", subagent_type: "x" },
        meta: { agentId: "different" },
      },
      {
        toolUseId: "toolu_01EjjbZhyVjr65SJ1sZoyKMn",
        input: { description: "Fix launcher PATH order", subagent_type: "ui-worker", model: "opus" },
        meta: { agentId: "a8bba541636933f7c", resolvedModel: "claude-opus-5[1m]" },
      },
    ]);
    expect(dispatch).toEqual({
      description: "Fix launcher PATH order",
      subagentType: "ui-worker",
      // the RESOLVED model beats the dispatch alias "opus"
      model: "claude-opus-5[1m]",
    });
  });

  it("stacks repeated reports for one agent under the FIRST message", () => {
    const msg = (id: string, text: string): RenderedMessage => ({
      id,
      role: "user",
      contentBlocks: [{ type: "text", text }],
      timestamp: 1,
      finalized: true,
    });
    const second = NOTIFICATION.replace("<status>completed</status>", "<status>stopped</status>");
    const groups = taskNotificationGroups([msg("m1", NOTIFICATION), msg("m2", second)]);
    expect(groups.get("m1")!.notifications).toHaveLength(2);
    // the repeat renders nothing of its own — that is what "one header" means
    expect(groups.get("m2")).toBeNull();
  });

  it("collects the Agent dispatches with their result metadata", () => {
    const messages: RenderedMessage[] = [
      {
        id: "a1",
        role: "assistant",
        contentBlocks: [
          {
            type: "tool_use",
            toolUseId: "t1",
            toolName: "Agent",
            input: { description: "worker" },
            result: { content: "", isError: false, meta: { agentId: "abc" } },
          },
        ],
        timestamp: 1,
        finalized: true,
      },
    ];
    expect(collectDispatches(messages)).toEqual([
      { toolUseId: "t1", input: { description: "worker" }, meta: { agentId: "abc" } },
    ]);
  });
});

// ---------------------------------------------------------------------------
// tool-result fields (item 2)
// ---------------------------------------------------------------------------
describe("tool-result fields that change what the operator understands", () => {
  it("the Edit widget prefers the APPLIED patch over the requested strings", () => {
    // structuredPatch, measured shape (14 records).
    const applied = parseAppliedPatch({
      structuredPatch: [
        { oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: [" import os", "-old line", "+new line", "+extra"] },
      ],
    })!;
    expect(applied.oldText).toBe("import os\nold line");
    expect(applied.newText).toBe("import os\nnew line\nextra");
    expect(applied.added).toBe(2);
    expect(applied.removed).toBe(1);
  });

  it("falls back to null when the result carries no patch (the widget then uses the input)", () => {
    expect(parseAppliedPatch(undefined)).toBeNull();
    expect(parseAppliedPatch({ structuredPatch: [] })).toBeNull();
    expect(parseAppliedPatch({ structuredPatch: [{ lines: [" only context"] }] })).toBeNull();
  });

  it("userModified is a badge only when CC actually says true (14 of 14 were false that day)", () => {
    expect(userModifiedAfterEdit({ userModified: true })).toBe(true);
    expect(userModifiedAfterEdit({ userModified: false })).toBe(false);
    expect(userModifiedAfterEdit(undefined)).toBe(false);
  });

  it("a timed-out Bash command no longer reads like a finished one", () => {
    const notes = bashRunNotes({ timedOutAfterMs: 120000, backgroundTaskId: "b9luj150a" })!;
    expect(notes.timeout).toBe("timed out after 120s -> moved to background");
    expect(notes.backgroundTaskId).toBe("b9luj150a");
  });

  it("surfaces CC's own words for the exit code", () => {
    expect(bashRunNotes({ returnCodeInterpretation: "No matches found" })!.returnCode).toBe(
      "No matches found",
    );
  });

  it("says nothing about a command that simply finished", () => {
    expect(bashRunNotes({ stdout: "ok", stderr: "" })).toBeNull();
    expect(bashRunNotes(undefined)).toBeNull();
  });

  it("an Agent row knows its worker, and whether it was resumed", () => {
    const fresh = agentDispatchResult({
      isAsync: true,
      agentId: "a8bba541636933f7c",
      outputFile: "/tmp/tasks/x.output",
    })!;
    expect(fresh).toEqual({
      agentId: "a8bba541636933f7c",
      resumed: false,
      async: true,
      outputFile: "/tmp/tasks/x.output",
    });
    const resumed = agentDispatchResult({ success: true, resumedAgentId: "a8bba541636933f7c" })!;
    expect(resumed.resumed).toBe(true);
    expect(resumed.agentId).toBe("a8bba541636933f7c");
    expect(agentDispatchResult({ stdout: "" })).toBeNull();
  });

  it("a clean hook summary is SILENCE — 50 'nothing happened' rows is the noise being removed", () => {
    expect(
      hookSummary({
        hookCount: 1,
        hookInfos: [{ command: "x", durationMs: 47 }],
        hookErrors: [],
        preventedContinuation: false,
        hasOutput: false,
      }),
    ).toBeNull();
  });

  it("a hook that ERRORED or stopped the turn is a row", () => {
    const errored = hookSummary({ hookCount: 2, hookErrors: ["hook x failed"], hasOutput: false })!;
    expect(errored.errors).toEqual(["hook x failed"]);
    expect(hookSummary({ hookCount: 1, hookErrors: [], preventedContinuation: true })!.preventedContinuation).toBe(true);
  });

  it("hunk reconstruction is shared with the Bash edit rows and counts both sides", () => {
    expect(hunksToTexts([{ lines: ["+a", "-b", " c"] }])).toEqual({
      oldText: "b\nc",
      newText: "a\nc",
      added: 1,
      removed: 1,
    });
    expect(hunksToTexts(undefined)).toEqual({ oldText: "", newText: "", added: 0, removed: 0 });
  });

  it("a tool_reference part renders as a NAME, not as the JSON it used to print", () => {
    expect(
      toolReferenceNames([
        { type: "tool_reference", tool_name: "SendMessage" },
        { type: "tool_reference", tool_name: "SendMessage" },
        { type: "text", text: "found 1" },
      ]),
    ).toEqual(["SendMessage"]);
    expect(toolReferenceNames("plain string")).toEqual([]);
  });
});
