// @vitest-environment jsdom
//
// B486 (owner 2026-11-08: "the plugin delivers something at session start - what is it, how should
// Mizar show it?"; the maintainer's pick: as recommended). A plugin's notices (system/informational, level
// "notice", "<plugin>: ...") were drawn one by one under "ℹ Claude Code:" and cut at 300 characters.
// Consecutive notices of one plugin are now one card signed by the plugin, each line whole.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@/lib/pty-auto-write", () => ({ ptyClearInputLine: () => Promise.resolve() }));

import { handleSystemEvent } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import type { RenderedMessage } from "@/lib/claude-session";
import { appendPluginNotice, parsePluginNotice } from "@/lib/plugin-notice";
import { SystemTextMessage } from "@/components/claude/messages/SystemTextMessage";

afterEach(cleanup);

const notice = (content: string, level = "notice") => ({ type: "system", subtype: "informational", level, content });
const LONG = "gamma: 1. **Go: start the run** (" + "nineteen tasks in three stages from the agreement; ".repeat(10) + ")";

function harness() {
  let msgs: RenderedMessage[] = [];
  const system: string[] = [];
  const ctx = {
    tab: { tabId: "t", session: { session_id: "s" } },
    sessionId: "s",
    setMessages: (f: RenderedMessage[] | ((p: RenderedMessage[]) => RenderedMessage[])) => {
      msgs = typeof f === "function" ? f(msgs) : f;
    },
    appendSystemMsg: (t: string) => system.push(t),
    setTurnState: vi.fn(), setPtyActivity: vi.fn(), setStuckTurn: vi.fn(), dispatchAuq: vi.fn(),
    turnInProgressRef: { current: false },
  };
  return { feed: (e: unknown) => handleSystemEvent(ctx as unknown as StreamEventContext, e as never), get msgs() { return msgs; }, system };
}

describe("B486 - a plugin's notices", () => {
  it("are told from Claude Code's own by level and prefix", () => {
    expect(parsePluginNotice(notice("gamma: last end 2026-11-08 09:38"))).toEqual({ name: "gamma", line: "last end 2026-11-08 09:38" });
    expect(parsePluginNotice(notice("gamma: gamma: switches all on"))).toEqual({ name: "gamma", line: "switches all on" });
    expect(parsePluginNotice(notice("Backgrounding after the current tool finishes", "warning"))).toBeNull();
    expect(parsePluginNotice(notice("Prompt dropped by a hook: the result is handled by code", "warning"))).toBeNull();
    expect(parsePluginNotice(notice("no prefix here"))).toBeNull();
  });

  it("consecutive notices of one plugin are one card; Claude Code's own keep the ℹ sign", () => {
    const h = harness();
    h.feed(notice("gamma: last end 2026-11-08 09:38: saved commits"));
    h.feed(notice(LONG));
    h.feed(notice("gamma: or tell me what you want"));
    h.feed(notice("Backgrounding after the current tool finishes", "warning"));
    expect(h.msgs).toHaveLength(1);
    const b = h.msgs[0]!.contentBlocks[0] as { type: string; text: string; title?: string };
    expect(b.title).toBe("plugin:gamma");
    expect(b.text.split("\n")).toHaveLength(3);
    expect(b.text).toContain("three stages from the agreement; )"); // whole, not cut at 300
    expect(h.system).toEqual(["ℹ Claude Code: Backgrounding after the current tool finishes"]);
  });

  it("another row between two notices starts a new card", () => {
    let list = appendPluginNotice([], "gamma", "one");
    list = [...list, { id: "u", role: "user", contentBlocks: [{ type: "text", text: "go" }], timestamp: 1, finalized: true }];
    list = appendPluginNotice(list, "gamma", "two");
    expect(list.filter((m) => m.role === "system")).toHaveLength(2);
  });

  it("draws the card signed by the plugin, a line per notice, no Claude Code sign", () => {
    render(<SystemTextMessage text={"last end 09:38\n1. **Go: start the run**\nor tell me what you want"} title="plugin:gamma" />);
    expect(screen.getByTestId("plugin-notice-sender").textContent).toBe("The gamma plugin");
    expect(screen.getAllByTestId("plugin-notice-line")).toHaveLength(3);
    expect(document.body.textContent).not.toContain("Claude Code");
  });
});
