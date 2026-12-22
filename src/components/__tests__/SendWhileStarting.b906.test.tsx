// @vitest-environment jsdom
//
// B906 (send-check S3 on a busy PC, 22.12): Enter in a pane whose session still starts did nothing and said
// nothing; the words stood in the box for good. FAILS BEFORE: not taken, nothing in the tray.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

const writeSession = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({ ...(await orig<Record<string, unknown>>()), writeSession: (...a: unknown[]) => writeSession(...a) }));

import { makeSend } from "@/components/pane-input/send-message";
import { useHeldDrain } from "@/components/pane/use-held-drain";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { useQueueStore } from "@/stores/queueStore";
import type { Tab } from "@/stores/tabsStore";

const starting: Tab = { tabId: "alpha", agentId: "alpha", label: "alpha", status: "spawning", overrides: {}, session: null };

async function send(tab: Tab, text: string) {
  let box = text;
  const taken = await makeSend({
    tab,
    text,
    setText: (v) => {
      box = typeof v === "function" ? v(box) : v;
    },
    relayTo: null,
    allCommands: [],
    setSendRefusal: () => {},
    editingRef: { current: null },
    setEditingQueued: () => {},
    setHistoryOffset: () => {},
  })();
  return { taken, box, queue: useQueueStore.getState().get("alpha") };
}
const drain = (tab: Tab, paneState: string) => renderHook(() => useHeldDrain({ tab, paneState, menuOpen: false, resultsOwed: 0, setOrphanedQueue: () => {} }));

beforeEach(() => {
  vi.useFakeTimers();
  writeSession.mockReset().mockResolvedValue(undefined);
  useQueueStore.setState({ byTab: {} });
  useAttachmentsStore.setState({ byTab: {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("B906: Enter while the session starts", () => {
  it("the message waits for the start, leaves the box, and goes once when the session is there", async () => {
    const r = await send(starting, "Look at the failing test");
    expect(r).toMatchObject({ taken: true, box: "" });
    expect(r.queue).toHaveLength(1);
    expect(r.queue[0]).toMatchObject({ text: "Look at the failing test", sessionId: null, waitsForStart: true });
    drain(starting, "spawning").unmount();
    await vi.advanceTimersByTimeAsync(500);
    expect(writeSession).not.toHaveBeenCalled();
    const ready: Tab = { ...starting, status: "ready", session: { session_id: "s-1", working_dir: "/w", agent_id: "alpha" } as Tab["session"] };
    drain(ready, "ready");
    await vi.advanceTimersByTimeAsync(5000);
    expect(writeSession).toHaveBeenCalledTimes(1);
    expect(writeSession.mock.calls[0]!.slice(0, 2)).toEqual(["s-1", "Look at the failing test"]);
    expect(useQueueStore.getState().get("alpha")).toHaveLength(0);
  });
  it("two messages keep their order; a resumed session takes its message mid-turn", async () => {
    await send(starting, "first");
    expect((await send(starting, "second")).queue.map((q) => q.text)).toEqual(["first", "second"]);
    useQueueStore.setState({ byTab: {} });
    expect((await send({ ...starting, overrides: { resume_uuid: "s-old" } }, "go on")).queue[0]).toMatchObject({ waitsForStart: true, afterAttach: true });
  });
  it("its files go with it, once; a command leaves them in the box", async () => {
    const file = { path: "/mock/shot.png", name: "shot.png" };
    useAttachmentsStore.getState().restore("alpha", [file]);
    expect((await send(starting, "/compact")).queue[0]).toMatchObject({ text: "/compact", attachmentPaths: [] });
    expect(useAttachmentsStore.getState().forTab("alpha")).toHaveLength(1);
    expect((await send(starting, "see this")).queue[1]).toMatchObject({ text: "see this\n\n/mock/shot.png", attachmentPaths: ["/mock/shot.png"] });
    expect(useAttachmentsStore.getState().forTab("alpha")).toHaveLength(0);
  });
  it("a pane whose start failed takes nothing: the words stay in the box", async () => {
    expect(await send({ ...starting, status: "error" }, "hello")).toMatchObject({ taken: false, box: "hello", queue: [] });
  });
});
