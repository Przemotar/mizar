// @vitest-environment jsdom
//
// Component test for the conversation export (session 234).
//
// T1746 item 2 (s832): the component is HEADLESS now — it used to render a sticky bar that
// floated over the transcript and covered the first line of text. It renders nothing and performs
// the two actions when the pane's ⋯ menu dispatches `lc-export-conversation`. These tests are the
// gate that it stays that way: one asserts NOTHING is drawn, the rest drive the event path.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, waitFor } from "@testing-library/react";
import { ConversationExportButton } from "../session/ConversationExportButton";
import { copyToClipboard } from "@/lib/copy-to-clipboard";
import type { RenderedMessage } from "@/lib/claude-session";

vi.mock("@/lib/copy-to-clipboard", () => ({
  copyToClipboard: vi.fn().mockResolvedValue(true),
}));

beforeEach(() => vi.mocked(copyToClipboard).mockClear());
afterEach(cleanup);

const SESSION = "sess-1";

const messages: RenderedMessage[] = [
  { id: "u1", role: "user", contentBlocks: [{ type: "text", text: "go" }], timestamp: 0, finalized: true },
  {
    id: "a1",
    role: "assistant",
    contentBlocks: [{ type: "tool_use", toolUseId: "t1", toolName: "Bash", input: { command: "ls" } }],
    timestamp: 60_000,
    finalized: true,
  },
];

function fireExport(sessionId: string, mode: "download" | "copy") {
  window.dispatchEvent(new CustomEvent("lc-export-conversation", { detail: { sessionId, mode } }));
}

describe("ConversationExportButton", () => {
  it("draws NOTHING over the transcript, with or without messages", () => {
    const empty = render(<ConversationExportButton messages={[]} meta={{}} sessionId={SESSION} />);
    expect(empty.container.innerHTML).toBe("");
    cleanup();
    const full = render(<ConversationExportButton messages={messages} meta={{}} sessionId={SESSION} />);
    expect(full.container.innerHTML).toBe("");
  });

  it("copy exports the COMPLETE conversation via resolveFull, not the rendered tail (s398 anti-truncation)", async () => {
    const tail: RenderedMessage[] = [
      { id: "a2", role: "assistant", contentBlocks: [{ type: "text", text: "TAIL ONLY" }], timestamp: 120_000, finalized: true },
    ];
    const full: RenderedMessage[] = [
      { id: "u1", role: "user", contentBlocks: [{ type: "text", text: "FULL FIRST" }], timestamp: 0, finalized: true },
      ...tail,
    ];
    const resolveFull = vi.fn().mockResolvedValue(full);
    render(<ConversationExportButton messages={tail} meta={{}} resolveFull={resolveFull} sessionId={SESSION} />);
    fireExport(SESSION, "copy");
    await waitFor(() => expect(resolveFull).toHaveBeenCalled());
    await waitFor(() => expect(copyToClipboard).toHaveBeenCalled());
    const md = vi.mocked(copyToClipboard).mock.calls[0]![0] as string;
    expect(md).toContain("FULL FIRST");
    expect(md).toContain("TAIL ONLY");
  });

  it("copy falls back to the live messages when resolveFull is absent", async () => {
    render(<ConversationExportButton messages={messages} meta={{}} sessionId={SESSION} />);
    fireExport(SESSION, "copy");
    await waitFor(() => expect(copyToClipboard).toHaveBeenCalled());
    const md = vi.mocked(copyToClipboard).mock.calls[0]![0] as string;
    expect(md).toContain("go");
  });

  it("ignores an export aimed at a DIFFERENT pane", async () => {
    render(<ConversationExportButton messages={messages} meta={{}} sessionId={SESSION} />);
    fireExport("some-other-session", "copy");
    await new Promise((r) => setTimeout(r, 20));
    expect(copyToClipboard).not.toHaveBeenCalled();
  });

  it("exports nothing when the conversation is empty", async () => {
    render(<ConversationExportButton messages={[]} meta={{}} sessionId={SESSION} />);
    fireExport(SESSION, "copy");
    await new Promise((r) => setTimeout(r, 20));
    expect(copyToClipboard).not.toHaveBeenCalled();
  });
});
