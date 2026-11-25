// @vitest-environment jsdom
//
// B365 (reports 2026-10-23-1730, shots): a file the agent sent streamed as Claude Code's screen text -
// the caption, then `› [image] <path> (234KB)` rows - and the pictures appeared only when the turn
// ended; he wants the stream to read like the finished reply all along. The fragment now draws the
// card the landed SendUserFile row draws, and the landed caption counts as the fragment having landed.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, act } from "@testing-library/react";
import { LiveReplyFragment } from "../claude/LiveReplyFragment";
import { SentFileCard } from "../conversation/SentFileCard";
import { splitSentFiles } from "@/lib/pty-reply";
import { useLiveReply } from "../stream-view/use-live-reply";
import type { RenderedMessage } from "@/lib/claude-session";

vi.mock("@/lib/tauri", async (orig) => ({ ...(await orig<typeof import("@/lib/tauri")>()), readFileBase64: vi.fn(() => new Promise(() => {})) }));
afterEach(cleanup);

const SCREEN = [
  "Screen mockups: B Review (light and dark, my pick), A Trace, C Case file.",
  "› [image] ~\\work\\shots\\sketch-b-light.png (234KB)",
  "› [image] ~\\work\\shots\\sketch-b-dark.png (237.6KB)",
].join("\n");

describe("B365: a sent file streams as the card it lands as", () => {
  it("the file rows are split off the reply text", () => {
    expect(splitSentFiles(SCREEN)).toEqual({
      prose: "Screen mockups: B Review (light and dark, my pick), A Trace, C Case file.",
      files: ["~\\work\\shots\\sketch-b-light.png", "~\\work\\shots\\sketch-b-dark.png"],
    });
    expect(splitSentFiles("plain reply\n› not a file row")).toEqual({ prose: "plain reply\n› not a file row", files: [] });
  });

  it("THE REPORT: the fragment draws the caption and the pictures, not the screen's [image] rows", () => {
    const live = render(<LiveReplyFragment text={SCREEN} />).getByTestId("live-reply-fragment");
    expect(live.textContent).not.toMatch(/\[image\]/);
    expect(live.querySelector("[data-testid='sent-file-card']")).not.toBeNull();
    const liveShape = { text: (live.textContent ?? "").replace(/\s+/g, " ").trim(), cards: live.querySelectorAll('.lc-sent-img').length };
    cleanup();
    const landed = render(
      <SentFileCard block={{ type: "tool_use", toolUseId: "t1", toolName: "SendUserFile", input: { files: ["C:/mock/work/shots/sketch-b-light.png", "C:/mock/work/shots/sketch-b-dark.png"], caption: "Screen mockups: B Review (light and dark, my pick), A Trace, C Case file." } }} />,
    ).getByTestId("sent-file-card");
    expect(liveShape.text).toContain("Screen mockups: B Review");
    expect(liveShape.cards).toBe(landed.querySelectorAll('.lc-sent-img').length);
    expect(liveShape.cards).toBeGreaterThan(0);
  });

  it("the landed SendUserFile caption counts as the fragment having landed", () => {
    const messages: RenderedMessage[] = [
      { id: "u", role: "user", contentBlocks: [{ type: "text", text: "show me" }], timestamp: 1, finalized: true },
      { id: "a", role: "assistant", contentBlocks: [{ type: "tool_use", toolUseId: "t1", toolName: "SendUserFile", input: { files: ["/mock/a.png"], caption: "Screen mockups: B Review (light and dark, my pick), A Trace, C Case file." } }], timestamp: 2, finalized: true },
    ];
    const { result } = renderHook(() => useLiveReply({ messages, turnState: { inProgress: true, startedAt: 1, lastUsage: null } }));
    act(() => result.current.setLiveReply(SCREEN));
    expect(result.current.showLiveReply).toBe(false);
  });
});
