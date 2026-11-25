// T1875 Done-when 3: when the turn ends and a message is still in Claude Code's INPUT line (not its
// queue, not the transcript), the T1855 unsent card takes over - the tray must not hold it forever.

import { describe, it, expect, beforeEach } from "vitest";
import { strandedQueuedIndex } from "@/lib/mid-turn-queue";
import { useMessageDeliveryStore, __resetDeliveryStoreForTests } from "@/stores/messageDeliveryStore";
import type { RenderedMessage } from "@/lib/claude-session";

const MID = "Also keep the timezone argument, the caller needs it";
const queued = (id: string, text: string): RenderedMessage =>
  ({ id, role: "user", contentBlocks: [{ type: "text", text }], timestamp: 1, finalized: true, midTurn: "queued" }) as RenderedMessage;

beforeEach(() => __resetDeliveryStoreForTests());

describe("T1875 - a queued message left in Claude Code's input after the turn", () => {
  it("is found only once the turn is over and the input line holds its words", () => {
    const msgs = [queued("user-local-m0", "something else entirely here"), queued("user-local-m1", MID)];
    expect(strandedQueuedIndex(msgs, MID, true)).toBe(-1);
    expect(strandedQueuedIndex(msgs, "", false)).toBe(-1);
    expect(strandedQueuedIndex(msgs, MID, false)).toBe(1);
  });

  it("an enqueue-confirmed bubble can still be declared unsent when it is found stranded", () => {
    const st = useMessageDeliveryStore.getState();
    st.note("s1", "user-local-m1", MID);
    st.confirm?.("s1", MID);
    useMessageDeliveryStore.setState((s) => ({ byBubble: { ...s.byBubble, "user-local-m1": { ...s.byBubble["user-local-m1"]!, state: "delivered" } } }));
    useMessageDeliveryStore.getState().markUnsent("user-local-m1", { afterQueue: true });
    expect(useMessageDeliveryStore.getState().stateOf("user-local-m1")).toBe("unsent");
  });
});
