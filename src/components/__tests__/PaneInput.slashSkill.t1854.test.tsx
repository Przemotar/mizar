// @vitest-environment jsdom
//
// T1854 (owner s850 20:44, screenshot `slash-skill-sent-as-paste.png`): "/expert-gap-analysis claude
// launcher" typed in the composer reached Claude Code as the 68-line SKILL.md body (a paste), with
// neither the command nor its arguments; the bubble read "[expert-gap-analysis] /expert-gap-..." and
// stayed "written, not confirmed". On the PTY transport Claude Code resolves the command itself.
// FAILS BEFORE: the composer invoked `expand_slash_command` and wrote the body.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

const SKILL_BODY = "---\nname: expert-gap-analysis\ndescription: x\n---\n# body";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === "list_slash_commands") {
      return [
        { name: "expert-gap-analysis", description: "Gap analysis", kind: "agent-skill" },
        { name: "my-cmd", description: "", kind: "user" },
      ];
    }
    if (cmd === "expand_slash_command") return SKILL_BODY;
    return [];
  }),
}));

const writeSession = vi.fn(async (_sessionId: string, _data: string) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (sessionId: string, data: string) => writeSession(sessionId, data),
}));

import { PaneInput } from "../pane-input/PaneInput";
import type { Tab } from "@/stores/tabsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useQueueStore } from "@/stores/queueStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { resetStoresBetweenTests } from "@/__tests__/helpers/reset-stores";

resetStoresBetweenTests(usePaneActivityStore, useQueueStore, useAttachmentsStore);
afterEach(cleanup);

const SESSION = { session_id: "s1", working_dir: "/tmp", agent_id: "alpha" } as Tab["session"];

async function send(tabId: string, value: string) {
  writeSession.mockClear();
  const echoed: string[] = [];
  const onEcho = (e: Event) => echoed.push((e as CustomEvent<{ text: string }>).detail.text);
  window.addEventListener("lc-local-user-msg", onEcho);
  const tab: Tab = { tabId, agentId: "alpha", label: "alpha", status: "ready", overrides: {}, session: SESSION };
  render(<PaneInput tab={tab} />);
  const textarea = screen.getByRole("textbox");
  // the command list has arrived (the popover lists it) before the message is sent
  fireEvent.change(textarea, { target: { value: "/expert" } });
  await screen.findByText("/expert-gap-analysis");
  fireEvent.change(textarea, { target: { value } });
  fireEvent.keyDown(textarea, { key: "Enter" });
  await vi.waitFor(() => expect(writeSession).toHaveBeenCalled());
  window.removeEventListener("lc-local-user-msg", onEcho);
  return echoed;
}

describe("a file-backed slash command on the PTY transport goes to Claude Code as typed (T1854)", () => {
  it("a project skill with arguments", async () => {
    const echoed = await send("tab-t1854-skill", "/expert-gap-analysis claude launcher");
    const written = writeSession.mock.calls.map((c) => (c as unknown[])[1]);
    expect(written.some((t) => String(t).startsWith("/expert-gap-analysis claude launcher"))).toBe(true);
    expect(written.some((t) => String(t).includes("name: expert-gap-analysis"))).toBe(false);
    expect(echoed.some((t) => t.startsWith("[expert-gap-analysis]"))).toBe(false);
  });

  it("a user command", async () => {
    await send("tab-t1854-user", "/my-cmd some args");
    const written = writeSession.mock.calls.map((c) => (c as unknown[])[1]);
    expect(written.some((t) => String(t).startsWith("/my-cmd some args"))).toBe(true);
    expect(written).not.toContain(SKILL_BODY);
  });
});
