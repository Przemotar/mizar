// T1748 item 4a (s832) — which message draws the report card, and with what.
//
// Two jobs the render path cannot do per-message:
//   1. The card's header (label / subagent_type / model) comes from the DISPATCH, which is an
//      `Agent` tool_use somewhere ABOVE in the same conversation.
//   2. "Multiple notifications for one agent (resumes) stack under one header" — a worker that is
//      resumed notifies again, and two cards for one agent is exactly the noise this replaces.
//
// So both are derived once from the whole message list, and the render path looks up by message id.

import type { RenderedMessage } from "@/lib/claude-session";
import {
  findDispatch,
  monitorNoticeOf,
  parseTaskNotification,
  type DispatchInfo,
  type TaskNotification,
} from "@/lib/task-notification";

export interface NotificationGroup {
  /** Every notification for this agent, oldest first. */
  notifications: TaskNotification[];
  dispatch: DispatchInfo | null;
}

/** CC has shipped the subagent tool under both names. */
const AGENT_TOOL_NAMES = new Set(["Agent", "Task"]);

/** The `Agent`/`Task` dispatches in this conversation, with their tool results' metadata. */
export function collectDispatches(
  messages: RenderedMessage[],
): Array<{ toolUseId: string; input: Record<string, unknown>; meta?: Record<string, unknown> }> {
  const out: Array<{ toolUseId: string; input: Record<string, unknown>; meta?: Record<string, unknown> }> = [];
  for (const m of messages) {
    for (const b of m.contentBlocks) {
      if (b.type !== "tool_use" || !AGENT_TOOL_NAMES.has(b.toolName)) continue;
      out.push({ toolUseId: b.toolUseId, input: b.input ?? {}, meta: b.result?.meta });
    }
  }
  return out;
}

/** The text of a user message, or null when it has none. */
export function userText(msg: RenderedMessage): string | null {
  if (msg.role !== "user") return null;
  const block = msg.contentBlocks.find((b) => b.type === "text");
  return block && block.type === "text" ? block.text : null;
}

/**
 * Map message id -> what to draw.
 *
 * The FIRST notification of an agent owns the card and carries the whole stack; every later one
 * maps to `null`, meaning "render nothing, it is already in the card above". A notification with no
 * task id cannot be grouped, so it owns its own card — grouping unidentifiable reports together
 * would merge two different workers.
 */
export function taskNotificationGroups(
  messages: RenderedMessage[],
): Map<string, NotificationGroup | null> {
  const dispatches = collectDispatches(messages);
  const out = new Map<string, NotificationGroup | null>();
  const headByTask = new Map<string, NotificationGroup>();
  // B492: a Monitor's events stack only while they come back to back (Claude Code draws one line per
  // event; one card for the whole watch hid every event after the first, and its payload).
  let lastMonitor: { taskId: string; group: NotificationGroup; index: number } | null = null;
  for (let index = 0; index < messages.length; index++) {
    const msg = messages[index]!;
    const text = userText(msg);
    if (!text) continue;
    const parsed = parseTaskNotification(text);
    if (!parsed) continue;
    const key = parsed.taskId;
    const monitor = monitorNoticeOf(parsed);
    if (monitor) {
      // Only EVENTS stack (the same rule as the background rows): the monitor's end is a row of its own.
      if (monitor.isEvent && key && lastMonitor && lastMonitor.taskId === key && lastMonitor.index === index - 1) {
        lastMonitor.group.notifications.push(parsed);
        lastMonitor.index = index;
        out.set(msg.id, null);
        continue;
      }
      const group: NotificationGroup = { notifications: [parsed], dispatch: null };
      lastMonitor = key && monitor.isEvent ? { taskId: key, group, index } : null;
      out.set(msg.id, group);
      continue;
    }
    if (key && headByTask.has(key)) {
      headByTask.get(key)!.notifications.push(parsed);
      out.set(msg.id, null);
      continue;
    }
    const group: NotificationGroup = {
      notifications: [parsed],
      dispatch: findDispatch(parsed, dispatches),
    };
    if (key) headByTask.set(key, group);
    out.set(msg.id, group);
  }
  return out;
}
