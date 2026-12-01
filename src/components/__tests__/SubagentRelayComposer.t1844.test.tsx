// @vitest-environment jsdom
//
// T1844 (owner s849): in a subagent's view the composer is back. Claude Code 2.1.280 takes a
// message for a subagent only in its own terminal agents view, which the launcher cannot drive
// safely yet - so the message goes to the MAIN session, labelled for the subagent, and the label is
// what makes that honest. These pin the label, the target session and the slash-command bypass.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue([]),
}));
const writeSession = vi.fn(async (_sessionId: string, _data: string) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (sessionId: string, data: string) => writeSession(sessionId, data),
}));
// B71: the B13 drive into Claude Code's subagent view, observed; it never gets the screen here, so
// it reports "not delivered" and the send falls through to the T1844 relay, as a real miss would.
const deliverToSubagent = vi.fn(async () => ({ ok: false as const, reason: "test: no screen", delivered: false }));
vi.mock("@/lib/subagent-direct", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  deliverToSubagent: (...a: unknown[]) => deliverToSubagent(...(a as [])),
}));

import { PaneInput } from "../pane-input/PaneInput";
import type { Tab } from "@/stores/tabsStore";
import type { SubagentTarget } from "@/components/claude/SubagentViewer";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useQueueStore } from "@/stores/queueStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { resetStoresBetweenTests } from "@/__tests__/helpers/reset-stores";
import { relayMessage, relayPlaceholder } from "@/lib/subagent-relay";

resetStoresBetweenTests(usePaneActivityStore, useQueueStore, useAttachmentsStore);
afterEach(() => {
  cleanup();
  writeSession.mockClear();
  deliverToSubagent.mockClear();
});

const TARGET: SubagentTarget = {
  parentSessionId: "s1",
  agentId: "a1b2c3",
  title: "Build the report button",
  agentType: "general-purpose",
};
const tab = (tabId: string): Tab => ({
  tabId,
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/tmp", agent_id: "alpha" } as Tab["session"],
});

describe("T1844 relay label", () => {
  it("names the subagent, its id and type, and asks the main session to relay it", () => {
    const out = relayMessage(TARGET, "stop and commit what you have");
    expect(out.startsWith('[Message for subagent "Build the report button" (agent id a1b2c3, type general-purpose)')).toBe(true);
    expect(out).toContain("Relay it to that subagent with SendMessage");
    expect(out.endsWith("\n\nstop and commit what you have")).toBe(true);
  });

  it("says where the message goes in the placeholder, short in a narrow pane", () => {
    expect(relayPlaceholder(TARGET, false)).toBe("Message for Build the report button");
    expect(relayPlaceholder(TARGET, true)).toBe("Message for this subagent");
  });
});

describe("T1844 composer in a subagent's view", () => {
  it("sends the labelled message to the MAIN session", async () => {
    render(<PaneInput tab={tab("t-relay")} relayTo={TARGET} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "stop and commit what you have" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() =>
      expect(writeSession).toHaveBeenCalledWith("s1", relayMessage(TARGET, "stop and commit what you have")),
    );
  });

  it("does not run a slash command typed for the subagent in the main session", async () => {
    render(<PaneInput tab={tab("t-relay-slash")} relayTo={TARGET} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "/clear" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", relayMessage(TARGET, "/clear")));
    expect(writeSession).not.toHaveBeenCalledWith("s1", "/clear");
  });

  it("B71: a slash command is never typed into Claude Code's subagent view", async () => {
    for (const cmd of ["/compact", "/clear keep the plan", "/rewind"]) {
      render(<PaneInput tab={tab(`t-b71-${cmd}`)} relayTo={TARGET} />);
      const textarea = screen.getByRole("textbox");
      fireEvent.change(textarea, { target: { value: cmd } });
      fireEvent.keyDown(textarea, { key: "Enter" });
      await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", relayMessage(TARGET, cmd)));
      cleanup();
    }
    expect(deliverToSubagent).not.toHaveBeenCalled();
  });

  it("B71: plain words still try the subagent's own view first", async () => {
    render(<PaneInput tab={tab("t-b71-plain")} relayTo={TARGET} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "stop and commit" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", relayMessage(TARGET, "stop and commit")));
    expect(deliverToSubagent).toHaveBeenCalledTimes(1);
  });

  it("without a subagent on screen, sends the text as typed", async () => {
    render(<PaneInput tab={tab("t-plain")} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "hello main" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", "hello main"));
  });
});
