// B529 (the maintainer's question 2026-11-18, "do we handle everything Claude Code shows?"): the census of two
// weeks of his transcripts found records Claude Code shows that the pane dropped. Shapes as measured
// (2.1.322-2.1.327), neutral words.
import { describe, it, expect, vi } from "vitest";
import { handleAttachmentEvent, handleSystemEvent } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import type { RenderedMessage } from "@/lib/claude-session";
import { isSilentSystemSubtype } from "@/lib/stream-json";
import { useRemoteControlStore } from "@/lib/remote-control";

function ctxStub() {
  let msgs: RenderedMessage[] = [];
  return {
    tab: { tabId: "t-b529", session: { session_id: "s" } },
    sessionId: "s",
    appendSystemMsg: vi.fn(),
    setMessages: vi.fn((f: (p: RenderedMessage[]) => RenderedMessage[]) => { msgs = f(msgs); }),
    rows: () => msgs.map((m) => (m.contentBlocks[0] as { text: string }).text),
  };
}

describe("B529: what Claude Code shows is no longer dropped", () => {
  it("gives the Remote Control link to the header (B545) and draws a disconnect once, a stopped hook and a hook's denial; the refusal record stays silent", () => {
    const ctx = ctxStub();
    const bridge = { type: "system", subtype: "bridge_status", content: "/remote-control is active · Continue here, on your phone, or at https://example.invalid/session_x" };
    handleSystemEvent(ctx as unknown as StreamEventContext, bridge as never);
    // B545 (the maintainer's pick C): no row; the header's remote mark holds the link
    expect(ctx.rows()).toEqual([]);
    expect(useRemoteControlStore.getState().links.s).toBe("https://example.invalid/session_x");
    const down = { type: "system", subtype: "bridge_status", content: "Remote Control disconnected — OAuth token unavailable — run /login to restore Remote Control" };
    handleSystemEvent(ctx as unknown as StreamEventContext, down as never);
    handleSystemEvent(ctx as unknown as StreamEventContext, down as never);
    expect(ctx.rows()).toEqual(["ℹ Claude Code: Remote Control disconnected — OAuth token unavailable — run /login to restore Remote Control"]);
    expect(useRemoteControlStore.getState().links.s).toBeUndefined();

    handleAttachmentEvent(ctx as unknown as StreamEventContext, { type: "attachment", attachment: { type: "hook_cancelled", hookName: "UserPromptSubmit", hookEvent: "UserPromptSubmit", command: "command hook 1", durationMs: 5343, timedOut: true, timeoutMs: 5000 } } as never);
    handleAttachmentEvent(ctx as unknown as StreamEventContext, { type: "attachment", attachment: { type: "hook_permission_decision", decision: "deny", hookEvent: "PermissionRequest", toolUseID: "t" } } as never);
    handleAttachmentEvent(ctx as unknown as StreamEventContext, { type: "attachment", attachment: { type: "hook_permission_decision", decision: "allow", hookEvent: "PermissionRequest", toolUseID: "t" } } as never);
    expect(ctx.appendSystemMsg.mock.calls.map((c) => c[0])).toEqual([
      "⚠ UserPromptSubmit hook timed out after 5.3 s and was stopped",
      "⛔ A PermissionRequest hook denied this tool call",
    ]);

    expect(isSilentSystemSubtype("model_refusal_no_fallback")).toBe(true);
  });
});
