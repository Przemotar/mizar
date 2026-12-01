// @vitest-environment jsdom
//
// T1874 symptom 3 (owner s851 10:50, screenshot): a screenshot + three lines of text rendered as a
// bubble "[Image #2]" with NO thumbnail plus a folded "Pasted text · 3 lines" block. The 13:03 build
// drew one bubble with the words and the picture.
//
// MEASURED on his record (CC 2.1.281, session 4dcadefe, line 1783, 08:49:18Z), text neutralised,
// shape byte-for-byte: the row's content is
//   [{type:"text", text:"[Image #2]\n\n<pasted_content id=\"f3cd\">\n...\n</pasted_content id=\"f3cd\">\n"},
//    {type:"image", source:{type:"base64", media_type:"image/png", data:...}}]
// The `<pasted_content>` branch built the bubble from the text alone: the image block was dropped
// and Claude Code's `[Image #2]` marker was printed as the maintainer's words.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { transcriptToRenderedMessages } from "@/lib/message-reducers";

const h = vi.hoisted(() => ({
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (e: { payload: unknown }) => void) => {
    h.listeners.set(name, cb);
    return Promise.resolve(() => h.listeners.delete(name));
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd === "read_claude_md_size") return Promise.resolve(0);
    if (cmd === "list_slash_commands") return Promise.resolve([]);
    return Promise.resolve(null);
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readResumeTranscript: vi.fn(async () => []),
  backfillObservabilityFromTranscript: vi.fn(async () => undefined),
  ptySendKeys: vi.fn(async () => undefined),
  // The composer's own thumbnail is drawn from the file it wrote.
  readFileBase64: vi.fn(async () => ({ mime: "image/png", data: "AAAA" })),
}));

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent, context }: {
    data?: unknown[];
    itemContent?: (i: number, d: unknown, ctx: unknown) => unknown;
    context?: unknown;
  }) => (
    <div data-testid="virtuoso-stub">
      {(data ?? []).map((d, i) => (
        <div key={i}>{itemContent?.(i, d, context) as React.ReactNode}</div>
      ))}
    </div>
  ),
}));

import { StreamView } from "../stream-view/StreamView";
import type { Tab } from "@/stores/tabsStore";
import { flushingStreamListener } from "@/__tests__/helpers/stream-records";

const SESSION_ID = "sess-t1874";
const TAB: Tab = {
  tabId: "tab-t1874",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/tmp", agent_id: "agent" } as Tab["session"],
};

const BODY = [
  "The question card is squeezed and I cannot read it properly.",
  "It should take the height it needs and scroll with the conversation.",
  "And the worktree guard refusals must be fixed.",
].join("\n");
const ROW_TEXT = `[Image #2]\n\n<pasted_content id="f3cd">\n${BODY}\n</pasted_content id="f3cd">\n`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const ROW = [
  { type: "text", text: ROW_TEXT },
  { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
];
const SHOT = "C:\\Users\\u\\AppData\\Local\\Temp\\claude-launcher-images\\clipboard-1790000000000.png";

function pushStdout(line: string) {
  const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`));
  if (!cb) throw new Error("no claude-stream listener");
  act(() => {
    cb({ payload: { type: "stdout", line } });
  });
}

const userRecord = (content: unknown) => JSON.stringify({ type: "user", message: { role: "user", content } });

async function mount() {
  const r = render(<StreamView tab={TAB} />);
  await act(async () => {
    await Promise.resolve();
  });
  return r;
}

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;
if (!("scrollTo" in Element.prototype)) {
  (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
}

beforeEach(() => h.listeners.clear());
afterEach(() => cleanup());

describe("T1874 - a screenshot + a folded paste is ONE bubble with the picture", () => {
  it("with the composer's bubble: one message, the thumbnail kept, no `[Image #2]` text", async () => {
    const { container } = await mount();
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", {
          detail: { sessionId: SESSION_ID, text: `${BODY}\n\n${SHOT}`, attachmentPaths: [SHOT], msgId: "m1" },
        }),
      );
    });
    pushStdout(userRecord(ROW));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(/\[Image #2\]/)).toBeNull();
    expect(screen.getAllByTestId("image-thumb")).toHaveLength(1);
    expect(container.querySelectorAll("[data-role='user'], [data-testid='user-message']").length).toBeLessThanOrEqual(1);
  });

  it("with no composer bubble (another keyboard, a resumed pane): the row's own image renders", async () => {
    await mount();
    pushStdout(userRecord(ROW));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(/\[Image #2\]/)).toBeNull();
    expect(screen.getAllByTestId("image-thumb")).toHaveLength(1);
  });

  it("the replay path: no `[Image #2]` text block next to the paste", () => {
    const out = transcriptToRenderedMessages([
      {
        role: "user",
        timestamp: "2026-09-24T08:49:18.482Z",
        blocks: [{ kind: "text", text: ROW_TEXT }],
      } as Parameters<typeof transcriptToRenderedMessages>[0][number],
    ]);
    expect(out[0]!.contentBlocks.some((b) => b.type === "text" && /\[Image #\d+\]/.test(b.text))).toBe(false);
  });
});
