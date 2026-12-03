// @vitest-environment jsdom
//
// B810 (the maintainer 3.12: a long message queued in a pane while its session worked was gone after
// the app was closed): the queue lived only in memory. FAILS BEFORE: nothing of the queue reached the
// storage, so a restore had nothing to carry.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { carryFromPreviousRun, persistQueues, pruneStaleDrafts, restoreComposer } from "@/lib/draft-store";
import { useQueueStore } from "@/stores/queueStore";

let stop: () => void = () => {};

describe("B810: a queued message survives closing the app", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useQueueStore.setState({ byTab: {} });
    stop = persistQueues();
  });
  afterEach(() => stop());

  it("a queued message is on disk at once and leaves it when it is sent", () => {
    useQueueStore.getState().push("tab-old-4", "a long message for after this turn", "sess-1", "echo-1", ["C:/tmp/a.png"]);
    const saved = JSON.parse(window.localStorage.getItem("lc-queue:tab-old-4") ?? "[]");
    expect(saved).toEqual([{ text: "a long message for after this turn", sessionId: "sess-1", queuedAt: expect.any(String), attachmentPaths: ["C:/tmp/a.png"] }]);
    useQueueStore.getState().shift("tab-old-4");
    expect(window.localStorage.getItem("lc-queue:tab-old-4")).toBeNull();
  });

  it("the restore carries the previous run's queue to the new pane, in order, waiting for the session", () => {
    useQueueStore.getState().push("tab-old-4", "first", "sess-1");
    useQueueStore.getState().push("tab-old-4", "second", "sess-1");
    // the app closes: memory is gone, the storage is not
    stop();
    useQueueStore.setState({ byTab: {} });
    stop = persistQueues();

    const carry = carryFromPreviousRun("tab-old-4");
    expect(carry?.queue?.map((q) => q.text)).toEqual(["first", "second"]);
    expect(window.localStorage.getItem("lc-queue:tab-old-4")).toBeNull();
    restoreComposer("tab-new-1", carry!);
    const queue = useQueueStore.getState().get("tab-new-1");
    expect(queue.map((q) => [q.text, q.sessionId, q.waitsForStart])).toEqual([
      ["first", "sess-1", true],
      ["second", "sess-1", true],
    ]);
    expect(JSON.parse(window.localStorage.getItem("lc-queue:tab-new-1") ?? "[]")).toHaveLength(2);
  });

  it("a queue no restore will carry is dropped at start, like a draft", () => {
    window.localStorage.setItem("lc-queue:tab-gone", JSON.stringify([{ text: "x", sessionId: null, queuedAt: "" }]));
    window.localStorage.setItem("lc-queue:tab-kept", JSON.stringify([{ text: "y", sessionId: null, queuedAt: "" }]));
    pruneStaleDrafts(new Set(["tab-kept"]));
    expect(window.localStorage.getItem("lc-queue:tab-gone")).toBeNull();
    expect(window.localStorage.getItem("lc-queue:tab-kept")).not.toBeNull();
  });
});
