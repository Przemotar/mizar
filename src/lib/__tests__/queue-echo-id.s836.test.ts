// s836 point O - one message, one bubble.
//
// THE OWNER'S SCREEN (22:12): a single sentence rendered three times. The composer drew an
// optimistic bubble, the backend refused the write ("BOOTING: the session has not drawn its input
// prompt yet"), the text went to the queue, and every delivery attempt drew ANOTHER bubble.
//
// The queue now carries the id of the bubble the message already drew, so a redelivery is a
// redelivery and not a new message. This file pins the store half; the render half (StreamView
// keeps one bubble per id) is pinned in components/__tests__/LocalUserEcho.s836.test.tsx.

import { describe, it, expect, beforeEach } from "vitest";
import { useQueueStore } from "@/stores/queueStore";

describe("a queued message remembers the bubble it already drew", () => {
  beforeEach(() => useQueueStore.setState({ byTab: {} }));

  it("carries the echo id through the queue", () => {
    useQueueStore.getState().push("tab-1", "check this", "sess-1", "msg-42");
    const [item] = useQueueStore.getState().get("tab-1");
    expect(item!.echoId).toBe("msg-42");
    expect(item!.text).toBe("check this");
  });

  it("a message queued without one (an older path) keeps working", () => {
    useQueueStore.getState().push("tab-1", "no id", "sess-1");
    const [item] = useQueueStore.getState().get("tab-1");
    expect(item!.echoId).toBeUndefined();
    // the drain falls back to the queue item's own id, which is also unique per message
    expect(item!.id).toMatch(/^q-\d+$/);
  });

  it("the id survives a shift/unshift round trip (a failed write re-queues the head)", () => {
    useQueueStore.getState().push("tab-1", "raz", "sess-1", "msg-1");
    const head = useQueueStore.getState().shift("tab-1")!;
    useQueueStore.getState().unshift("tab-1", head);
    expect(useQueueStore.getState().get("tab-1")[0]!.echoId).toBe("msg-1");
  });
});
