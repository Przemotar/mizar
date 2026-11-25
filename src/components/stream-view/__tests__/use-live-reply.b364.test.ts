// @vitest-environment jsdom
//
// B364 (report 2026-10-23-1550): Claude Code's informational notice ("A process claiming the address
// uds:... asked to be told when this session is next idle") reached the pane twice - the grey info
// line from the transcript's system/informational record, and the screen mirror reading the same
// notice (painted with the reply bullet) as reply text, drawn bold under it.
import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useLiveReply } from "../use-live-reply";
import { CC_NOTICE_PREFIX, handleSystemEvent } from "../handle-system-event";
import type { RenderedMessage } from "@/lib/claude-session";
import type { StreamEventContext } from "../event-context";

const NOTICE =
  String.raw`A process claiming the address uds:\\.\pipe\LOCAL\cc-msg-0123456789abcdef0123456789abcdef (no verifiable pid) asked to be told when this session is next idle — it will get one automated status notice; a one-line status detail is included only if that address is registered to the same process in the session registry (a same-user process can register itself).`;
const SCREEN = String.raw`A process claiming the address uds:\\.\pipe\LOCAL\cc-msg-0123456789abcdef0123456789abcdef (no verifiable pid)` + "\nasked to be told when this session is next idle";
const turn = { inProgress: true, startedAt: 1, lastUsage: null };
// the shapes the pane really holds: appendSystemMessage writes a `system` block
const msg = (id: string, role: RenderedMessage["role"], text: string): RenderedMessage => ({ id, role, contentBlocks: [role === "system" ? { type: "system", text } : { type: "text", text }], timestamp: 1, finalized: true });

function live(messages: RenderedMessage[], fragment: string) {
  const { result } = renderHook(() => useLiveReply({ messages, turnState: turn }));
  act(() => result.current.setLiveReply(fragment));
  return result.current.showLiveReply;
}

describe("B364: a notice draws once, as the info line", () => {
  it("THE REPORT: the screen's copy of the notice is not drawn as a reply", () => {
    expect(live([msg("u", "user", "go on"), msg("n", "system", `${CC_NOTICE_PREFIX}${NOTICE.slice(0, 299)}…`)], SCREEN)).toBe(false);
  });
  it("a real reply printing after a notice still streams", () => {
    expect(live([msg("u", "user", "go on"), msg("n", "system", `${CC_NOTICE_PREFIX}${NOTICE}`)], "Here is what I found in the registry file.")).toBe(true);
  });
  it("a notice from an earlier turn does not hide this turn's fragment", () => {
    expect(live([msg("n", "system", `${CC_NOTICE_PREFIX}${NOTICE}`), msg("u", "user", "again")], SCREEN)).toBe(true);
  });
  it("the info line marks its cut instead of stopping mid-sentence", () => {
    const lines: string[] = [];
    const ctx = { tab: { tabId: "t", session: { session_id: "s" } }, sessionId: "s", appendSystemMsg: (t: string) => lines.push(t) } as unknown as StreamEventContext;
    handleSystemEvent(ctx, { type: "system", subtype: "informational", content: NOTICE, level: "notice" } as never);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.endsWith("registered to the same process in…")).toBe(true);
    expect(lines[0]!.length).toBeLessThanOrEqual(CC_NOTICE_PREFIX.length + 300);
  });
});
