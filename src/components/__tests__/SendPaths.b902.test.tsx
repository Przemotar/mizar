// @vitest-environment jsdom
//
// B902 (the outside review before 0.2): a message sent as the answer to a question, sent twice, sent
// after it was taken back, or typed words written over.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
const writeSession = vi.fn(async (_sid: string, _data: string) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (sid: string, data: string) => writeSession(sid, data),
}));

import { PaneInput } from "../pane-input/PaneInput";
import { MidTurnTray } from "../stream-view/MidTurnTray";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import type { RenderedMessage } from "@/lib/claude-session";
import type { AuqMenu } from "@/lib/pty-auq";
import { filesInUse, leftInBox, stashCount, popStash } from "@/lib/draft-store";
import { park, readWaitingRoom } from "@/lib/waiting-room";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { trackWrite, useWritesInFlight } from "@/lib/write-in-flight";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useQueueStore } from "@/stores/queueStore";
import type { Tab } from "@/stores/tabsStore";
import { resetStoresBetweenTests } from "@/__tests__/helpers/reset-stores";

resetStoresBetweenTests(usePaneActivityStore, useQueueStore, useWritesInFlight, useAttachmentsStore);

const tab = { tabId: "t1", agentId: "alpha", label: "alpha", status: "ready", overrides: {}, session: { session_id: "s1", spawned_at: "x", working_dir: "/tmp", agent_id: "alpha" } } as unknown as Tab;
const box = () => screen.getByTestId("composer") as HTMLTextAreaElement;
const nothing = () => {};
const tray = (ccItems: RenderedMessage[] = []) =>
  render(<MidTurnTray tabId="t1" sessionId="s1" ccItems={ccItems} ccQueueOnScreen onCcSendNow={nothing} onCcEdit={nothing} onCcRemove={nothing} inCcQueue={() => false} />);

beforeEach(() => {
  window.localStorage.clear();
  writeSession.mockReset();
  writeSession.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("B902 the tray", () => {
  it("does not send a held message while a question is open: its Enter would answer it", () => {
    useQueueStore.getState().push("t1", "after this turn", "s1");
    tray();
    const send = screen.getByRole("button", { name: "Send now" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    act(() => usePaneActivityStore.setState({ menuOpenByTab: { t1: true } }));
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(writeSession).not.toHaveBeenCalled();
    expect(useQueueStore.getState().get("t1")).toHaveLength(1);
  });

  it("does not offer to take back a message that is on its way", async () => {
    vi.useFakeTimers();
    try {
      const message = { id: "user-local-m1", role: "user", midTurn: "queued", timestamp: 1, contentBlocks: [{ type: "text", text: "B" }] } as unknown as RenderedMessage;
      let written = () => {};
      void trackWrite("m1", new Promise<void>((r) => (written = r)));
      tray([message]);
      const off = () => ["tray-cc-edit", "tray-cc-remove"].map((id) => (screen.getByTestId(id) as HTMLButtonElement).disabled);
      expect(off()).toEqual([true, true]);
      written();
      await act(async () => void (await vi.advanceTimersByTimeAsync(5000))); // Claude Code never said it queued it
      expect(off()).toEqual([false, false]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("B902 the box", () => {
  it("a second Enter while a command is being written sends nothing more, and words typed since stay", async () => {
    let written = () => {};
    writeSession.mockImplementationOnce(() => new Promise<void>((r) => (written = r)));
    render(<PaneInput tab={tab} />);
    fireEvent.change(box(), { target: { value: "/clear" } });
    fireEvent.keyDown(box(), { key: "Escape" }); // the command menu
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(writeSession).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.change(box(), { target: { value: "something new" } });
    await act(async () => written());
    expect(writeSession).toHaveBeenCalledTimes(1);
    expect(box().value).toBe("something new");
  });

  it("keeps only what was typed after the sent words", () => {
    expect(leftInBox("go", "go")).toBe("");
    expect(leftInBox("go\nand this", "go")).toBe("and this");
    expect(leftInBox("gone", "go")).toBe("gone");
    expect(leftInBox("", "go")).toBe("");
  });

  it("Edit of a parked or a queued message puts the typed words aside first", () => {
    park("s1", "a parked thought");
    useQueueStore.getState().push("t1", "a queued one", "s1");
    render(<PaneInput tab={tab} />);
    fireEvent.change(box(), { target: { value: "typing this" } });
    fireEvent.click(screen.getByTestId("waiting-room-edit"));
    expect(box().value).toBe("a parked thought");
    expect(popStash("t1")).toBe("typing this");
    const id = useQueueStore.getState().get("t1")[0]!.id;
    act(() => void window.dispatchEvent(new CustomEvent("lc-edit-queued", { detail: { tabId: "t1", id } })));
    expect(box().value).toBe("a queued one");
    expect(stashCount("t1")).toBe(1);
  });
});

describe("B902 Edit on one message while another stands in the box", () => {
  const edit = (id: string) => act(() => void window.dispatchEvent(new CustomEvent("lc-edit-queued", { detail: { tabId: "t1", id } })));
  const queue = () => useQueueStore.getState().get("t1").map((q) => [q.text, q.attachmentPaths ?? []]);

  it("typed words with a picture are parked together: it does not go out with the other message", () => {
    park("s1", "a parked thought");
    useAttachmentsStore.getState().add("t1", ["/mock/mine.png"]);
    render(<PaneInput tab={tab} />);
    fireEvent.change(box(), { target: { value: "look at this" } });
    fireEvent.click(screen.getByTestId("waiting-room-edit"));
    expect(box().value).toBe("a parked thought");
    expect(useAttachmentsStore.getState().forTab("t1")).toEqual([]);
    expect(readWaitingRoom("s1").map((m) => [m.text, m.attachments?.map((a) => a.path)])).toEqual([["look at this", ["/mock/mine.png"]]]);
  });

  it("the edited queued message goes back changed, with its own files only", () => {
    useQueueStore.getState().push("t1", "first\n\n/mock/one.png", "s1", undefined, ["/mock/one.png"]);
    useQueueStore.getState().push("t1", "second", "s1");
    park("s1", "a parked thought");
    const [first, second] = useQueueStore.getState().get("t1").map((q) => q.id);
    render(<PaneInput tab={tab} />);
    edit(first!);
    expect(box().value).toBe("first"); // its file is a chip, not a path in the text
    fireEvent.change(box(), { target: { value: "first, better" } });
    edit(second!);
    expect(box().value).toBe("second");
    expect(queue()).toEqual([["first, better\n\n/mock/one.png", ["/mock/one.png"]]]);
    expect(useAttachmentsStore.getState().forTab("t1")).toEqual([]);
    // a parked one now: Esc after it is no longer the queued edit's
    fireEvent.click(screen.getByTestId("waiting-room-edit"));
    expect(queue().map(([text]) => text)).toEqual(["first, better\n\n/mock/one.png", "second"]);
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(box().value).toBe("a parked thought");
  });

  it("files that a waiting message names are told to the start's clean-up", () => {
    park("s1", "x", [{ path: "/mock/parked.png", name: "parked.png" }]);
    window.localStorage.setItem("lc-queue:t9", JSON.stringify([{ text: "y", attachmentPaths: ["/mock/queued.png"] }]));
    window.localStorage.setItem("lc-closed-drafts", JSON.stringify({ s2: { draft: "", stash: [], at: 1, attachments: [{ path: "/mock/box.png", name: "box.png" }] } }));
    expect(filesInUse().sort()).toEqual(["/mock/box.png", "/mock/parked.png", "/mock/queued.png"]);
  });
});

describe("B902 the permission card", () => {
  const asks = (index: number): AuqMenu =>
    ({ source: "permission", header: "Do you want to proceed?", multiSelect: false, options: [{ index: 1, label: "Yes", selected: true }, { index: 2, label: "No", selected: false }], permission: { tool: "Bash", command: "pnpm test", stack: { index, total: 2 } } }) as unknown as AuqMenu;

  it("the same command asked for by a second subagent can be answered at once", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<PtyAuqPrompt menu={asks(1)} onSelect={onSelect} onSubmitText={nothing} onSubmit={nothing} />);
    fireEvent.click(screen.getByText("Yes"));
    fireEvent.click(screen.getByText("Yes"));
    expect(onSelect).toHaveBeenCalledTimes(1); // the first one is on its way
    rerender(<PtyAuqPrompt menu={asks(2)} onSelect={onSelect} onSubmitText={nothing} onSubmit={nothing} />);
    fireEvent.click(screen.getByText("Yes"));
    expect(onSelect).toHaveBeenCalledTimes(2);
  });
});
