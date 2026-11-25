import { describe, it, expect } from "vitest";
import { deriveActiveSubagents, prettyModel } from "../subagent-list";
import type { RenderedMessage } from "@/lib/claude-session";

function agentMsg(
  ts: number,
  id: string,
  input: Record<string, unknown>,
  done = false,
  toolName = "Agent",
): RenderedMessage {
  return {
    id: `m-${id}`,
    role: "assistant",
    timestamp: ts,
    finalized: true,
    contentBlocks: [
      {
        type: "tool_use",
        toolUseId: id,
        toolName,
        input,
        ...(done ? { result: { content: "done", isError: false } } : {}),
      },
    ],
  };
}

describe("deriveActiveSubagents (s813)", () => {
  it("lists a dispatched-but-unfinished Agent as live", () => {
    const live = deriveActiveSubagents([
      agentMsg(1000, "a1", { description: "Coverage audit", subagent_type: "general-purpose", model: "claude-opus-5" }),
    ]);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({
      id: "a1",
      title: "Coverage audit",
      subagentType: "general-purpose",
      model: "claude-opus-5",
      startedAt: 1000,
      depth: 0,
    });
  });

  it("drops a subagent once its tool_result arrives (finished = out of the tray)", () => {
    const live = deriveActiveSubagents([
      agentMsg(1000, "a1", { description: "done one" }, true),
    ]);
    expect(live).toHaveLength(0);
  });

  it("also drops on an ERROR result (finished is finished)", () => {
    const msg = agentMsg(1000, "a1", { description: "failed one" });
    (msg.contentBlocks[0] as { result?: unknown }).result = { content: "boom", isError: true };
    expect(deriveActiveSubagents([msg])).toHaveLength(0);
  });

  it("model null => inherited (not invented)", () => {
    const live = deriveActiveSubagents([agentMsg(1000, "a1", { description: "no model" })]);
    expect(live[0]!.model).toBeNull();
  });

  it("accepts both 'Agent' and 'Task' tool names", () => {
    const live = deriveActiveSubagents([
      agentMsg(1000, "a1", { description: "as Agent" }, false, "Agent"),
      agentMsg(1001, "a2", { description: "as Task" }, false, "Task"),
    ]);
    expect(live.map((s) => s.id)).toEqual(["a1", "a2"]);
  });

  it("sorts oldest-first", () => {
    const live = deriveActiveSubagents([
      agentMsg(3000, "late", { description: "late" }),
      agentMsg(1000, "early", { description: "early" }),
    ]);
    expect(live.map((s) => s.id)).toEqual(["early", "late"]);
  });

  it("ignores non-agent tool calls", () => {
    const live = deriveActiveSubagents([agentMsg(1000, "b", { command: "ls" }, false, "Bash")]);
    expect(live).toHaveLength(0);
  });
});

// s835 (owner, live) — a BACKGROUND dispatch vanished from the tray the instant it launched, so
// the strip fell through to its from-disk row (no tokens, and a "writing · Ns ago" age that resets
// on every write). ROOT CAUSE: `run_in_background: true` returns its tool_result IMMEDIATELY —
// "Async agent launched successfully…" — while the agent runs for minutes, and the old rule was
// "a result means it finished".
//
// Every shape below is verbatim from this machine's own transcript (CC 2.1.270, s835).
describe("a background-dispatched Agent stays live until it reports back", () => {
  const LAUNCH_ACK =
    "Async agent launched successfully. (This tool result is internal metadata — never quote or " +
    "paste any part of it, including the agentId below, into a user-facing reply.)\nagentId: ad7fac47be7b63f62";

  const bg = (id: string, done = false): RenderedMessage =>
    ({
      id: `m-${id}`,
      role: "assistant",
      timestamp: 1000,
      finalized: true,
      contentBlocks: [
        {
          type: "tool_use",
          toolUseId: id,
          toolName: "Agent",
          input: {
            description: "Launcher fix batch s835 worker",
            subagent_type: "general-purpose",
            model: "opus",
            run_in_background: true,
          },
          ...(done ? { result: { content: LAUNCH_ACK, isError: false } } : {}),
        },
      ],
    } as RenderedMessage);

  /** The completion Claude Code writes — a user row carrying the dispatch's own tool-use id. */
  const notification = (toolUseId: string, status = "completed"): RenderedMessage => ({
    id: `n-${toolUseId}`,
    role: "user",
    timestamp: 5000,
    finalized: true,
    contentBlocks: [
      {
        type: "text",
        text:
          `<task-notification>\n<task-id>a71e2a154c1447f21</task-id>\n` +
          `<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n` +
          `<summary>Agent "Launcher fix batch s835 worker" finished</summary>\n</task-notification>`,
      },
    ],
  });

  it("THE DEFECT: the launch acknowledgement does not retire the row", () => {
    const live = deriveActiveSubagents([bg("t1", true)]);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ id: "t1", background: true, title: "Launcher fix batch s835 worker" });
  });

  it("leaves the tray when its task-notification arrives", () => {
    expect(deriveActiveSubagents([bg("t1", true), notification("t1")])).toHaveLength(0);
    // a failure is just as final as a completion
    expect(deriveActiveSubagents([bg("t1", true), notification("t1", "failed")])).toHaveLength(0);
  });

  it("a notification for a DIFFERENT dispatch does not retire this one", () => {
    expect(deriveActiveSubagents([bg("t1", true), notification("toolu_other")])).toHaveLength(1);
  });

  it("a real answer in the result retires it even without a notification (sync fallback)", () => {
    const finished = agentMsg(1000, "t2", { description: "x", run_in_background: true }, true);
    expect(deriveActiveSubagents([finished])).toHaveLength(0);
  });

  it("a SYNCHRONOUS dispatch is unaffected: a result still means finished", () => {
    expect(deriveActiveSubagents([agentMsg(1000, "s1", { description: "x" }, true)])).toHaveLength(0);
    expect(deriveActiveSubagents([agentMsg(1000, "s1", { description: "x" })])[0]!.background).toBe(false);
  });

  it("recognises a background dispatch by its ack alone, when the input did not say so", () => {
    // Older CC versions did not carry `run_in_background` in the input; the ack is the other tell.
    const noFlag: RenderedMessage = {
      id: "m-t3",
      role: "assistant",
      timestamp: 1000,
      finalized: true,
      contentBlocks: [
        {
          type: "tool_use",
          toolUseId: "t3",
          toolName: "Task",
          input: { description: "x" },
          result: { content: LAUNCH_ACK, isError: false },
        },
      ],
    };
    expect(deriveActiveSubagents([noFlag])).toHaveLength(1);
  });
});

describe("prettyModel", () => {
  it("renders the ids the transcripts actually carry", () => {
    expect(prettyModel("claude-opus-5")).toBe("Opus 5");
    expect(prettyModel("opus-4-5")).toBe("Opus 4.5");
    expect(prettyModel("opus")).toBe("opus"); // nothing to split — passthrough, never invented
  });
});
