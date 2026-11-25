// B492 - Monitor and background work, from a frame-by-frame comparison with Claude Code 2.1.319's
// own screen. Neutral fixtures in the MEASURED shapes (no text of a real session):
//
//   Monitor tool_use   input { command, description, timeout_ms }
//   its result         "Monitor started (task <id>, expires in 2m unless the source ends first; …)"
//                      toolUseResult { taskId, timeoutMs, persistent }
//   each event         user <task-notification><task-id>…</task-id>
//                      <summary>Monitor event: "<description>"</summary><event>tick 6</event>…
//   its end            … <status>completed</status><summary>Monitor "<description>" stream ended</summary>
//   a background Agent result: an ARRAY of text blocks, "Async agent launched successfully. …"

import { describe, it, expect } from "vitest";
import type { RenderedBlock, RenderedMessage } from "@/lib/claude-session";
import { groupActions, computeUnitKeys } from "@/lib/action-grouping";
import { buildDisplayRows, collapseBackgroundTurns, findBackgroundTurns } from "@/lib/background-turns";
import { taskNotificationGroups } from "@/lib/task-notification-groups";
import { isAgentNotification, monitorNoticeOf, monitorPayloadsLine, parseTaskNotification } from "@/lib/task-notification";
import {
  backgroundCountLabel,
  isExpired,
  runningBackgroundCommands,
  startedInThisProcess,
} from "@/lib/background-commands";
import { rowStat, rowTitle } from "@/lib/conversation-new";
import { deriveActiveSubagents } from "@/lib/subagent-list";
import { formatTokensBare } from "@/lib/subagent-row";
import { extractLiveReply } from "@/lib/pty-reply";

const T0 = Date.parse("2026-11-08T10:00:00Z");
const MON = "bmon00001";
const DESC = "Tick counter from a mock interval";

let seq = 0;
function msg(role: RenderedMessage["role"], blocks: RenderedBlock[], at: number, originLabel?: string): RenderedMessage {
  return { id: `m${++seq}`, role, contentBlocks: blocks, timestamp: at, finalized: true, ...(originLabel ? { originLabel } : {}) };
}

function monitorUse(at: number): RenderedMessage {
  return msg(
    "assistant",
    [
      {
        type: "tool_use",
        toolUseId: "toolu_mon",
        toolName: "Monitor",
        input: { command: "node /mock/alpha/tick.js", description: DESC, timeout_ms: 120000 },
        result: {
          isError: false,
          content: `Monitor started (task ${MON}, expires in 2m unless the source ends first). You will be notified on each event.`,
          meta: { taskId: MON, timeoutMs: 120000, persistent: false },
        },
      } as RenderedBlock,
    ],
    at,
  );
}

function shellUse(at: number, id = "bsh00001"): RenderedMessage {
  return msg(
    "assistant",
    [
      {
        type: "tool_use",
        toolUseId: `toolu_${id}`,
        toolName: "Bash",
        input: { command: "sleep 75", description: "Sleep 75 seconds", run_in_background: true },
        result: { isError: false, content: `Command running in background with ID: ${id}. Output is being written to: /mock/tasks/${id}.output.` },
      } as RenderedBlock,
    ],
    at,
  );
}

function event(n: number, at: number): RenderedMessage {
  const text = `<task-notification>\n<task-id>${MON}</task-id>\n<summary>Monitor event: "${DESC}"</summary>\n<event>tick ${n}</event>\n</task-notification>`;
  return msg("user", [{ type: "text", text }], at, "notification");
}

function streamEnded(at: number): RenderedMessage {
  const text = `<task-notification>\n<task-id>${MON}</task-id>\n<status>completed</status>\n<summary>Monitor "${DESC}" stream ended</summary>\n<event>tick 25</event>\n</task-notification>`;
  return msg("user", [{ type: "text", text }], at, "notification");
}

function reply(text: string, at: number): RenderedMessage {
  return msg("assistant", [{ type: "text", text }], at);
}

describe("B492 finding 1 - every Monitor event keeps its payload", () => {
  it("parses the event and the end in the measured shapes", () => {
    const ev = parseTaskNotification((event(6, T0).contentBlocks[0] as { text: string }).text)!;
    expect(monitorNoticeOf(ev)).toEqual({ description: DESC, isEvent: true, payload: "tick 6", ending: null });
    const end = parseTaskNotification((streamEnded(T0).contentBlocks[0] as { text: string }).text)!;
    expect(monitorNoticeOf(end)).toMatchObject({ isEvent: false, ending: "stream ended" });
    expect(isAgentNotification(ev.summary)).toBe(false);
  });

  it("names a run of events the way Claude Code counts them", () => {
    expect(monitorPayloadsLine(["tick 6"])).toBe("tick 6");
    expect(monitorPayloadsLine(["tick 6", "tick 7", "tick 8"])).toBe("tick 6-8");
    expect(monitorPayloadsLine(["build ok", "lint failed"])).toBe("lint failed (+1 earlier)");
  });

  it("back-to-back events of one monitor are ONE background row that names them all", () => {
    seq = 0;
    const messages = [monitorUse(T0), event(6, T0 + 1000), event(7, T0 + 3000), event(8, T0 + 5000), reply("Still waiting.", T0 + 6000), event(9, T0 + 7000)];
    const units = groupActions(messages);
    const turns = findBackgroundTurns(units);
    expect(turns.map((t) => t.summary)).toEqual([
      `Monitor event: tick 6-8 · ${DESC}`,
      `Monitor event: tick 9 · ${DESC}`,
    ]);
    expect(turns[0]!.monitorEvents).toEqual(["tick 6", "tick 7", "tick 8"]);
    // The reply after the run still shows under its row (B23).
    const keys = computeUnitKeys(units);
    const rows = collapseBackgroundTurns(buildDisplayRows(units, keys), units, keys, new Set());
    expect(rows.filter((r) => r.kind === "background")).toHaveLength(2);
  });

  it("the expanded run draws one monitor row holding every event, never a subagent card", () => {
    seq = 0;
    const messages = [monitorUse(T0), event(1, T0 + 1000), event(2, T0 + 3000), reply("ok", T0 + 4000), event(3, T0 + 5000)];
    const groups = taskNotificationGroups(messages);
    const first = groups.get(messages[1]!.id)!;
    expect(first.notifications.map((n) => n.event)).toEqual(["tick 1", "tick 2"]);
    expect(groups.get(messages[2]!.id)).toBeNull();
    // Work between them: the next event opens its own row, with its own payload.
    expect(groups.get(messages[4]!.id)!.notifications.map((n) => n.event)).toEqual(["tick 3"]);
  });
});

describe("B492 finding 2 - the Monitor tool row is the monitor's start, with its timeout", () => {
  it("names the description and says started · timeout 120s", () => {
    seq = 0;
    const block = monitorUse(T0).contentBlocks[0] as Extract<RenderedBlock, { type: "tool_use" }>;
    const title = rowTitle(block);
    expect(title.verb).toBe("Monitor");
    expect(title.name).toBe(DESC);
    expect(title.full).toContain(`started · task ${MON} · timeout 120s`);
    expect(rowStat(block)).toEqual({ kind: "text", text: "started · timeout 120s" });
  });
});

describe("B492 finding 3 - shells and monitors are counted apart, in Claude Code's words", () => {
  it("a monitor runs until its end, not until its first event", () => {
    seq = 0;
    const started = [shellUse(T0), monitorUse(T0 + 500)];
    expect(backgroundCountLabel(runningBackgroundCommands([...started, event(1, T0 + 2000), event(2, T0 + 4000)]))).toBe("1 shell, 1 monitor");
    expect(backgroundCountLabel(runningBackgroundCommands([...started, event(1, T0 + 2000), streamEnded(T0 + 9000)]))).toBe("1 shell");
    expect(backgroundCountLabel([{ kind: "shell" }, { kind: "shell" }])).toBe("2 shells");
  });
});

describe("B492 finding 4 - the tray lists a background agent as soon as its call returns", () => {
  it("an ack in an ARRAY of text blocks is a launch, not a finish", () => {
    seq = 0;
    const m = msg(
      "assistant",
      [
        {
          type: "tool_use",
          toolUseId: "toolu_agent1",
          toolName: "Agent",
          input: { description: "Run a mock sleep", subagent_type: "general-purpose", run_in_background: true },
          result: { isError: false, content: [{ type: "text", text: "Async agent launched successfully.\nagentId: a0000mock" }] },
        } as RenderedBlock,
      ],
      T0,
    );
    expect(deriveActiveSubagents([m]).map((s) => s.title)).toEqual(["Run a mock sleep"]);
  });

  it("an agent with no usage read yet shows no bare 0", () => {
    expect(formatTokensBare(0)).toBe("");
    expect(formatTokensBare(31_800)).toBe("31.8k");
  });
});

describe("B492 finding 5 - CC's `N background agents launched` block is never reply text", () => {
  it("is not mirrored as a reply (with its tree rows)", () => {
    const screen = [
      "❯ do the mock steps",
      "",
      "● Monitor(Tick counter from a mock interval)",
      "  ⎿  Monitor started · task bmon00001 · timeout 120s",
      "",
      "● 2 background agents launched (↓ to manage)",
      "   ├ Run a mock sleep",
      "   └ Run a mock sleep (second)",
      "",
      "✻ Inferring… (25s)",
    ];
    expect(extractLiveReply(screen)).toBeNull();
  });

  it("a 2.1.319 Monitor event row (no quote) is a notice, never the reply", () => {
    const screen = ["❯ do the mock steps", "", "● Monitor event: tick 5 · Tick counter from a mock interval", "", "✻ Inferring… (36s)"];
    expect(extractLiveReply(screen)).toBeNull();
  });
});

describe("B492 finding 6 - on a resume, tasks of a process that is gone are not running", () => {
  it("a start before this process was spawned does not count; one after it does", () => {
    const spawned = T0 + 281 * 3600_000;
    expect(startedInThisProcess({ startedAt: T0 }, spawned)).toBe(false);
    expect(startedInThisProcess({ startedAt: spawned + 1000 }, spawned)).toBe(true);
    expect(startedInThisProcess({ startedAt: T0 }, null)).toBe(true);
  });
});

describe("B492 review - one rule for a monitor's end in both layers", () => {
  it("[call, ev1, ev2, stream ended]: the events are one row, the end its own, in rows and groups alike", () => {
    seq = 0;
    const messages = [monitorUse(T0), event(1, T0 + 1000), event(2, T0 + 3000), streamEnded(T0 + 5000)];
    const turns = findBackgroundTurns(groupActions(messages));
    expect(turns.map((t) => t.summary)).toEqual([`Monitor event: tick 1-2 · ${DESC}`, `Monitor "${DESC}" stream ended`]);
    const groups = taskNotificationGroups(messages);
    expect(groups.get(messages[1]!.id)!.notifications.map((n) => n.event)).toEqual(["tick 1", "tick 2"]);
    expect(groups.get(messages[2]!.id)).toBeNull();
    expect(groups.get(messages[3]!.id)!.notifications.map((n) => n.summary)).toEqual([`Monitor "${DESC}" stream ended`]);
  });
});

describe("B492 review - the live mirror and Monitor rows", () => {
  it("a reply that opens with `3 background agents launched` is still mirrored", () => {
    const screen = ["❯ do it", "", "● 3 background agents launched to do it all, here is why:", "  each takes one part.", "", "✻ Inferring…"];
    expect(extractLiveReply(screen)).toBe("3 background agents launched to do it all, here is why:\neach takes one part.");
  });

  it("a reply still streaming above a Monitor event row is kept, without the event", () => {
    const screen = [
      "❯ do it",
      "",
      "● Here is the first part",
      "  of the reply",
      "",
      "● Monitor event: tick 2 · Tick counter from a mock interval",
      "",
      "✻ Inferring…",
    ];
    expect(extractLiveReply(screen)).toBe("Here is the first part\nof the reply");
  });
});

describe("B492 review - background ends per envelope, monitors expire", () => {
  it("one block holding a monitor event and a shell completion ends only the shell", () => {
    seq = 0;
    const text =
      `<task-notification>\n<task-id>${MON}</task-id>\n<summary>Monitor event: "${DESC}"</summary>\n<event>tick 3</event>\n</task-notification>\n` +
      `<task-notification>\n<task-id>bsh00001</task-id>\n<status>completed</status>\n<summary>Background command "Sleep 75 seconds" completed (exit code 0)</summary>\n</task-notification>`;
    const both = msg("user", [{ type: "text", text }], T0 + 3000, "notification");
    expect(backgroundCountLabel(runningBackgroundCommands([shellUse(T0), monitorUse(T0 + 500), both]))).toBe("1 monitor");
  });

  it("a non-persistent monitor is over at its start + timeout; a persistent one never", () => {
    const [mon] = runningBackgroundCommands([monitorUse(T0)]);
    expect(mon!.timeoutMs).toBe(120000);
    expect(isExpired(mon!, T0 + 119_000)).toBe(false);
    expect(isExpired(mon!, T0 + 120_000)).toBe(true);
    expect(isExpired({ startedAt: T0, timeoutMs: null }, T0 + 9e9)).toBe(false);
  });
});
