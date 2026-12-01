// @vitest-environment jsdom
//
// B45 (report 2026-10-01 20:20): a message stayed in the tray "Claude Code queue · goes in at the
// next pause" for an hour after it went in, and a copy of it appeared in the conversation. The
// message carried an attached FOLDER. MEASURED on the reported transcript (CC 2.1.287):
//   enqueue {content: "<text>\n\nE:\<folder>"}  ->  remove {same content, reason: "absorbed_mid_turn"}
// The bubble's words are `<text>`; the record's are `<text>` + the folder path, which the echo
// normalizer did not drop (it knows only paths with a file extension). Nothing matched, so the
// tray kept it and the enqueue drew a second bubble.
//
// FAILS BEFORE: the tray item is still there after the remove.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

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
}));

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readResumeTranscript: vi.fn(async () => []),
  backfillObservabilityFromTranscript: vi.fn(async () => undefined),
  ptySendKeys: vi.fn(async () => undefined),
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
import { __resetDeliveryStoreForTests } from "@/stores/messageDeliveryStore";
import { __resetQueueLedgerForTests } from "@/lib/mid-turn-queue";
import { flushingStreamListener } from "@/__tests__/helpers/stream-records";

const SESSION_ID = "sess-b45";
const TAB: Tab = {
  tabId: "tab-b45",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/tmp", agent_id: "agent" } as Tab["session"],
};
const MID = "Also keep the timezone argument, the caller needs it";

function push(record: unknown) {
  const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`));
  if (!cb) throw new Error("no claude-stream listener");
  act(() => cb({ payload: { type: "stdout", line: JSON.stringify(record) } }));
}
const assistant = (id: string, text: string) => ({
  type: "assistant",
  message: { id, role: "assistant", content: [{ type: "text", text }] },
});

async function mount() {
  render(<StreamView tab={TAB} />);
  await act(async () => {
    await Promise.resolve();
  });
}
const transcriptText = () => screen.getByTestId("transcript").textContent ?? "";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;
if (!("scrollTo" in Element.prototype)) {
  (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
}

beforeEach(() => {
  h.listeners.clear();
  __resetDeliveryStoreForTests();
  __resetQueueLedgerForTests();
});
afterEach(() => cleanup());

const FOLDER = "E:\\_backup_2024";
function sendWithFolder(folder = FOLDER) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent("lc-local-user-msg", {
        detail: { sessionId: SESSION_ID, text: `${MID}\n\n${folder}`, attachmentPaths: [folder], msgId: "m1", midTurn: true },
      }),
    );
  });
}

describe("B45 - a queued message with an attached folder leaves the tray", () => {
  it("THE CASE: enqueue + remove with the folder path release the tray item, once", async () => {
    await mount();
    push(assistant("a1", "Indexing the drive."));
    sendWithFolder();
    expect(screen.getAllByTestId("tray-cc-item")).toHaveLength(1);
    push({ type: "queue-operation", operation: "enqueue", content: `${MID}\n\n${FOLDER}` });
    expect(screen.getAllByTestId("tray-cc-item")).toHaveLength(1);
    push({ type: "queue-operation", operation: "remove", content: `${MID}\n\n${FOLDER}`, reason: "absorbed_mid_turn" });
    push(assistant("a2", "Checking that folder for duplicates."));
    expect(screen.queryByTestId("tray-cc-item")).toBeNull();
    expect(transcriptText().split(MID)).toHaveLength(2); // in the conversation exactly once
  });

  it("a dequeue (it became the next turn) releases it too", async () => {
    await mount();
    push(assistant("a1", "Indexing the drive."));
    sendWithFolder();
    push({ type: "queue-operation", operation: "enqueue", content: `${MID}\n\n${FOLDER}` });
    push({ type: "queue-operation", operation: "dequeue" });
    expect(screen.queryByTestId("tray-cc-item")).toBeNull();
  });

  it("a folder path with a space is one attachment: not in the bubble, and the tray still clears", async () => {
    const spaced = "E:\\_backup 2024 photos";
    await mount();
    push(assistant("a1", "Indexing the drive."));
    sendWithFolder(spaced);
    expect(screen.getByTestId("tray-cc-item").textContent).not.toContain("photos");
    push({ type: "queue-operation", operation: "enqueue", content: `${MID}\n\n${spaced}` });
    push({ type: "queue-operation", operation: "remove", content: `${MID}\n\n${spaced}`, reason: "absorbed_mid_turn" });
    expect(screen.queryByTestId("tray-cc-item")).toBeNull();
    expect(transcriptText()).not.toContain("photos");
  });
});
