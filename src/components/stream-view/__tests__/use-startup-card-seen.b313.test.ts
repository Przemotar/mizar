// @vitest-environment jsdom
//
// B313 review: the "start-up card answered" flag counts a card seen once the notice is in, and only
// for the session it was seen in (StreamView lives on across a restart in the same tab).
import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import { useStartupCardSeen } from "../use-startup-card-seen";
import { NOT_READY_NOTICE } from "@/lib/startup-notice";
import type { RenderedMessage } from "@/lib/claude-session";
import type { AuqMenu } from "@/lib/pty-auq";

const notice: RenderedMessage = {
  id: "sys-1",
  role: "system",
  contentBlocks: [{ type: "system", text: NOT_READY_NOTICE }],
  timestamp: 0,
  finalized: true,
};
const card = { source: "mcp-server-dialog", header: "New MCP server", options: [] } as unknown as AuqMenu;

type P = { sid: string; messages: RenderedMessage[]; menu: AuqMenu | null };
const setup = (initial: P) =>
  renderHook(({ sid, messages, menu }: P) => useStartupCardSeen(sid, messages, menu), { initialProps: initial });

describe("useStartupCardSeen (B313)", () => {
  it("a card up while the notice is in counts, and stays counted once answered", () => {
    const h = setup({ sid: "s1", messages: [notice], menu: card });
    expect(h.result.current).toBe(true);
    h.rerender({ sid: "s1", messages: [notice], menu: null });
    expect(h.result.current).toBe(true);
  });

  it("a card answered before the notice came in does not", () => {
    const h = setup({ sid: "s1", messages: [], menu: card });
    h.rerender({ sid: "s1", messages: [], menu: null });
    h.rerender({ sid: "s1", messages: [notice], menu: null });
    expect(h.result.current).toBe(false);
  });

  it("a restart in the same pane starts over", () => {
    const h = setup({ sid: "s1", messages: [notice], menu: card });
    h.rerender({ sid: "s2", messages: [notice], menu: null });
    expect(h.result.current).toBe(false);
  });
});
