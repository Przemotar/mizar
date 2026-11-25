// @vitest-environment jsdom
//
// Visual audit M11 (s850): one subagent wore three statuses at once - "running" in its own window
// (the window hard-coded it), COMPLETED on the report card (Claude Code's raw word), RUNNING in
// the sidebar. The status now has ONE source, the parent transcript's report, read through
// `subagentStateFromReport`, and ONE vocabulary (`SUBAGENT_STATE_LABEL`). The detached window
// cannot read the parent pane's messages, so it takes the state it was opened with and follows the
// main window's `subagent-state:<agentId>` announcements after that.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, act, waitFor } from "@testing-library/react";

const handlers = new Map<string, (evt: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (evt: { payload: unknown }) => void) => {
    handlers.set(name, cb);
    return () => handlers.delete(name);
  }),
  emit: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => new Promise(() => {})),
}));

import { SubagentWindow } from "../SubagentWindow";
import { subagentStateFromReport, SUBAGENT_STATE_LABEL, subagentStateEvent } from "@/lib/subagent-view";

afterEach(() => {
  cleanup();
  handlers.clear();
});

describe("one status for a subagent (M11)", () => {
  it("maps the report the card shows to the words the viewer shows", () => {
    expect(subagentStateFromReport(null)).toBe("running");
    expect(subagentStateFromReport("completed")).toBe("finished");
    expect(subagentStateFromReport("failed")).toBe("failed");
    expect(subagentStateFromReport("killed")).toBe("stopped");
    expect(SUBAGENT_STATE_LABEL.stopped).toBe("stopped");
  });

  it("the detached window starts from the state it was opened with, not a hard-coded running", () => {
    render(<SubagentWindow parentSessionId="p1" agentId="a1" initialState="finished" />);
    expect(screen.getByTestId("subagent-breadcrumb").textContent).toContain("finished");
    expect(screen.getByTestId("subagent-breadcrumb").textContent).not.toContain("running");
  });

  it("follows the main window when the report lands later", async () => {
    render(<SubagentWindow parentSessionId="p1" agentId="a1" />);
    expect(screen.getByTestId("subagent-breadcrumb").textContent).toContain("running");
    await waitFor(() => expect(handlers.has(subagentStateEvent("a1"))).toBe(true));
    act(() => handlers.get(subagentStateEvent("a1"))?.({ payload: { state: "failed" } }));
    expect(screen.getByTestId("subagent-breadcrumb").textContent).toContain("failed");
  });
});
