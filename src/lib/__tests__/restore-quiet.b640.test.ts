// B640 (measured on the restore harness: 6 restored panes, 6 "finished its turn" sounds): a resumed
// pane whose history closed long ago is idle, not a turn that just ended.
import { describe, expect, it, beforeEach } from "vitest";
import { isAnnouncedTurnEnd } from "../attention";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { turnSignal } from "@/components/stream-view/pane-machine";

describe("E11: a restore does not announce turns that ended long ago", () => {
  beforeEach(() => usePaneActivityStore.setState({ byTab: {} } as never));

  it("the end a resume writes is not announced; a real end after it is", () => {
    turnSignal("alpha", { kind: "resumed", lastTurnClosed: true, now: Date.now() });
    const a = usePaneActivityStore.getState().byTab.alpha!;
    expect(a.lastEndTurnTs).toBeGreaterThan(0);
    expect(isAnnouncedTurnEnd(a.lastEndTurnTs, 0, a.resumedEndTs)).toBe(false);
    expect(isAnnouncedTurnEnd(a.lastEndTurnTs + 5000, a.lastEndTurnTs, a.resumedEndTs)).toBe(true);
    expect(isAnnouncedTurnEnd(a.lastEndTurnTs, a.lastEndTurnTs, a.resumedEndTs)).toBe(false);
  });
});
