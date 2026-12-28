// @vitest-environment jsdom
//
// B492 - a Monitor's events draw as one monitor row with every payload, never as a subagent report.
// (The monitor itself is a row of the bottom panel: dock/__tests__/DockCommands.b911.test.tsx.)

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import type { RenderedMessage } from "@/lib/claude-session";
import { taskNotificationGroups } from "@/lib/task-notification-groups";
import { MessageDispatch } from "../messages/MessageDispatch";

const T0 = Date.parse("2026-11-08T10:00:00.000Z");
const DESC = "Tick counter from a mock interval";

function event(id: string, n: number): RenderedMessage {
  const text = `<task-notification>\n<task-id>bmon1</task-id>\n<summary>Monitor event: "${DESC}"</summary>\n<event>tick ${n}</event>\n</task-notification>`;
  return { id, role: "user", timestamp: T0 + n * 1000, finalized: true, originLabel: "notification", contentBlocks: [{ type: "text", text }] };
}

afterEach(cleanup);

describe("B492 - a Monitor's events in the conversation", () => {
  it("draw one monitor row naming tick 1-3 and listing each, never `Subagent reported`", () => {
    const messages = [event("e1", 1), event("e2", 2), event("e3", 3)];
    const groups = taskNotificationGroups(messages);
    render(
      <>
        {messages.map((m) => (
          <MessageDispatch key={m.id} msg={m} verbose={false} isTranscriptMode={false} notificationGroup={groups.get(m.id)} isNotification />
        ))}
      </>,
    );
    const rows = screen.getAllByTestId("monitor-events-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("tick 1-3");
    expect(screen.getByTestId("monitor-events-list").textContent).toContain("tick 2");
    expect(document.body.textContent).not.toMatch(/Subagent/);
  });
});
