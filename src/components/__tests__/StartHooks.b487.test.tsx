// @vitest-environment jsdom
//
// B487 (owner 2026-11-08: "the plugin delivers something at session start - what does it inject?";
// the maintainer's pick: as recommended). A SessionStart hook's text goes into the model's context; neither the
// terminal nor the pane drew it. The hooks of one start are now ONE quiet folded row. This changes
// B264's "hook output is never drawn" for start hooks only, on the maintainer's word.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@/lib/pty-auto-write", () => ({ ptyClearInputLine: () => Promise.resolve() }));

import { handleAttachmentEvent } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import type { RenderedMessage } from "@/lib/claude-session";
import { SystemTextMessage } from "@/components/claude/messages/SystemTextMessage";
import { START_HOOKS_TITLE } from "@/lib/start-hooks";

afterEach(cleanup);

const hook = (hookName: string, content: string, hookEvent = "SessionStart", chars?: number) => ({
  type: "attachment",
  attachment: { type: "hook_success", hookName, hookEvent, content, ...(chars ? { chars } : {}) },
});

function harness() {
  let msgs: RenderedMessage[] = [];
  const ctx = {
    tab: { tabId: "t" }, sessionId: "s",
    setMessages: (f: RenderedMessage[] | ((p: RenderedMessage[]) => RenderedMessage[])) => {
      msgs = typeof f === "function" ? f(msgs) : f;
    },
    appendSystemMsg: vi.fn(),
  };
  return { feed: (e: unknown) => handleAttachmentEvent(ctx as unknown as StreamEventContext, e as never), get msgs() { return msgs; } };
}

describe("B487 - what the start hooks added", () => {
  it("the hooks of one start are one row; other hooks and empty text draw nothing", () => {
    const h = harness();
    h.feed(hook("SessionStart:clear", "Shell traps:\n1. quote paths"));
    h.feed(hook("SessionStart:clear", "The agents of this machine: alpha, beta"));
    h.feed(hook("PostToolUse:Bash", "ok", "PostToolUse"));
    h.feed(hook("SessionStart:clear", "   "));
    expect(h.msgs).toHaveLength(1);
    const b = h.msgs[0]!.contentBlocks[0] as { type: string; text: string; title?: string };
    expect(b.title).toBe(START_HOOKS_TITLE);
    expect(JSON.parse(b.text)).toHaveLength(2);
  });

  it("folded, it says how many and how much; open, each hook's name and text", () => {
    const text = JSON.stringify([
      { name: "SessionStart:startup", content: "Shell traps:\n1. quote paths", chars: 3100 },
      { name: "SessionStart:startup", content: "The agents of this machine", chars: 26 },
    ]);
    render(<SystemTextMessage text={text} title={START_HOOKS_TITLE} />);
    expect(screen.getByTestId("start-hooks-toggle").textContent).toContain("Start hooks added context · 2 · 3.1k chars");
    expect(screen.queryAllByTestId("start-hook")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("start-hooks-toggle"));
    const shown = screen.getAllByTestId("start-hook");
    expect(shown).toHaveLength(2);
    expect(shown[0]!.textContent).toContain("SessionStart:startup");
    expect(shown[0]!.textContent).toContain("first 27 chars of 3.1k chars");
    expect(shown[1]!.textContent).toContain("The agents of this machine");
  });
});
