// @vitest-environment jsdom
//
// C2 (pick A, 2026-12-20): the queued, the held and the parked messages are ONE list above the composer,
// each row saying when it goes. FAILS BEFORE: two blocks, and a parked row said nothing.
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MidTurnTray } from "@/components/stream-view/MidTurnTray";
import { renderWaitingRoom } from "@/components/pane-input/WaitingRoom";
import { __resetComposerStore, useComposerStore } from "@/stores/composerStore";
import { useQueueStore } from "@/stores/queueStore";
import type { RenderedMessage } from "@/lib/claude-session";
import type { ParkedMessage } from "@/lib/waiting-room";
import type { Tab } from "@/stores/tabsStore";

vi.mock("@/lib/lost-terminal", () => ({ sendOrReattach: vi.fn() }));

const queued = { id: "m1", role: "user", contentBlocks: [{ type: "text", text: "queued one" }] } as unknown as RenderedMessage;
const park = (n: number): ParkedMessage[] => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, text: `parked ${i}`, parkedAt: "2026-12-20T10:00:00Z" }) as unknown as ParkedMessage);

function Pane({ cc, parked: initial }: { cc: RenderedMessage[]; parked: ParkedMessage[] }) {
  const [parked, setParked] = useState(initial);
  const [roomOpen, setRoomOpen] = useState(false);
  const slot = useComposerStore((s) => s.waitSlotByTab.t1 ?? null);
  return (
    <>
      <MidTurnTray tabId="t1" sessionId="s1" ccItems={cc} ccQueueOnScreen onCcSendNow={() => {}} onCcEdit={() => {}} onCcRemove={() => {}} inCcQueue={() => true} />
      {renderWaitingRoom({ canSend: true, tab: { tabId: "t1" } as Tab, parked, setParked, roomKey: "k", roomOpen, setRoomOpen, sendParked: () => {}, setText: () => {}, makeRoom: () => {}, inputRef: { current: null }, slot })}
    </>
  );
}

describe("C2: one list of the messages that wait", () => {
  beforeEach(() => {
    __resetComposerStore();
    useQueueStore.setState({ byTab: {} });
  });
  afterEach(cleanup);

  it("queued, held, parked: one list in that order, each row with its when and the same action names", () => {
    useQueueStore.getState().push("t1", "held one", "s1");
    const { container } = render(<Pane cc={[queued]} parked={park(1)} />);
    expect(container.querySelectorAll(".lc-wait")).toHaveLength(1);
    const rows = [...container.querySelectorAll<HTMLElement>(".lc-wait-row")];
    expect(rows.map((r) => [r.dataset.kind, r.querySelector(".lc-wait-text")!.textContent, r.querySelector(".lc-wait-end > .lc-wait-when")!.textContent])).toEqual([
      ["cc", "queued one", "next pause"],
      ["held", "held one", "after this turn"],
      ["parked", "parked 0", "when you send it"],
    ]);
    for (const r of rows) expect(within(r).getAllByRole("button").map((b) => b.textContent).slice(1)).toEqual(["Send now", "Edit", "Remove"]);
  });

  it("parked alone are a list of their own; three fold behind one row", () => {
    const { container } = render(<Pane cc={[]} parked={park(3)} />);
    expect(container.querySelectorAll(".lc-wait")).toHaveLength(1);
    expect(screen.queryAllByTestId("waiting-room-item")).toHaveLength(0);
    expect(screen.getByTestId("waiting-room-chip").textContent).toBe("3 parked");
  });

  it("the last queued message gone, the parked ones stand on their own again", () => {
    const { rerender, container } = render(<Pane cc={[queued]} parked={park(1)} />);
    expect(within(screen.getByTestId("mid-turn-tray")).getByTestId("waiting-room-item")).toBeTruthy();
    rerender(<Pane cc={[]} parked={park(1)} />);
    expect(screen.queryByTestId("mid-turn-tray")).toBeNull();
    expect(container.querySelector(".lc-wait [data-testid='waiting-room-item']")).toBeTruthy();
  });
});
