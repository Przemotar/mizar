// @vitest-environment jsdom
//
// s836 point T (owner) - a queued message is not sent yet, so it is still his to change.
//
// Click the chip -> the text comes into the composer and the chip leaves the queue while it is
// being edited. Esc restores it untouched. (B264: the cases where Enter put it back at the same
// position ran on the `-p` transport's own queue, which went with that transport.)

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
const writeSession = vi.fn(async (_sessionId: string, _data: string) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (sessionId: string, data: string) => writeSession(sessionId, data),
}));

import { PaneInput } from "../pane-input/PaneInput";
import { useQueueStore } from "@/stores/queueStore";
import type { Tab } from "@/stores/tabsStore";
import { turnSignal } from "@/components/stream-view/pane-machine";

const SESSION = { session_id: "s1", working_dir: "/tmp", agent_id: "worker" } as Tab["session"];
const TAB: Tab = {
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: SESSION,
};

/** The pane must be BUSY for a send to queue rather than write - that is when editing matters. */
function makeBusy() {
  turnSignal(TAB.tabId, { kind: "heartbeat", now: Date.now() });
}

const editChip = (id: string) =>
  act(() => {
    window.dispatchEvent(new CustomEvent("lc-edit-queued", { detail: { tabId: TAB.tabId, id } }));
  });

beforeEach(() => {
  useQueueStore.setState({ byTab: {} });
  writeSession.mockClear();
  useQueueStore.getState().push(TAB.tabId, "abc", "s1");
  useQueueStore.getState().push(TAB.tabId, "second", "s1");
  makeBusy();
});
afterEach(cleanup);

const queueTexts = () => useQueueStore.getState().get(TAB.tabId).map((i) => i.text);

describe("editing a queued message", () => {
  it("Esc restores the chip unchanged, at its position", () => {
    render(<PaneInput tab={TAB} />);
    const first = useQueueStore.getState().get(TAB.tabId)[0]!;
    editChip(first.id);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "something else entirely" } });
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(queueTexts()).toEqual(["abc", "second"]);
    expect(textarea.value).toBe("");
  });

  it("picking up a second chip mid-edit does not drop the first", () => {
    render(<PaneInput tab={TAB} />);
    const [first, second] = useQueueStore.getState().get(TAB.tabId);
    editChip(first!.id);
    editChip(second!.id);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("second");
    expect(queueTexts()).toEqual(["abc"]);
  });
});
