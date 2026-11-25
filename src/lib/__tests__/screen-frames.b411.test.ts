// B411 part 2a: a pane reading the Rust screen model's frames falls back to its hidden xterm when
// the frames stop for good - the Rust side dropped its channel (a send failed) or the session's
// model panicked and was dropped (`screen_model_status`), or the subscription itself failed - and
// says so once. A session whose reader ended (`idle`) keeps reading the frames.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
let status: string | Error = "live";
let subscribe: number | Error = 7;

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (m: unknown) => void = () => {};
  },
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args });
    if (cmd === "screen_model_subscribe") {
      if (subscribe instanceof Error) throw subscribe;
      return subscribe;
    }
    if (cmd === "screen_model_status") {
      if (status instanceof Error) throw status;
      return status;
    }
    return null;
  }),
}));

import { STATUS_POLL_MS, subscribeScreenFrames } from "../screen-frames";

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("B411 part 2a: the frames' fallback to the hidden xterm", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    calls.length = 0;
    status = "live";
    subscribe = 7;
  });
  afterEach(() => vi.useRealTimers());

  const polls = () => calls.filter((c) => c.cmd === "screen_model_status").length;

  it("keeps reading while the model is live or between readers, and polls its status", async () => {
    const lost = vi.fn();
    const stop = subscribeScreenFrames("alpha", () => {}, lost);
    await flush();
    vi.advanceTimersByTime(STATUS_POLL_MS);
    await flush();
    status = "idle";
    vi.advanceTimersByTime(STATUS_POLL_MS);
    await flush();
    expect(polls()).toBe(2);
    expect(calls.find((c) => c.cmd === "screen_model_status")?.args).toEqual({ sessionId: "alpha", id: 7 });
    expect(lost).not.toHaveBeenCalled();
    stop();
    vi.advanceTimersByTime(STATUS_POLL_MS * 3);
    expect(polls()).toBe(2);
  });

  for (const s of ["dropped", "broken"]) {
    it(`falls back once when the status is ${s}, and stops the subscription`, async () => {
      const lost = vi.fn();
      subscribeScreenFrames("beta", () => {}, lost);
      await flush();
      status = s;
      vi.advanceTimersByTime(STATUS_POLL_MS);
      await flush();
      vi.advanceTimersByTime(STATUS_POLL_MS * 3);
      await flush();
      expect(lost).toHaveBeenCalledTimes(1);
      expect(lost.mock.calls[0][0]).toContain(s);
      expect(polls()).toBe(1);
      expect(calls.some((c) => c.cmd === "screen_model_unsubscribe" && c.args.id === 7)).toBe(true);
    });
  }

  it("falls back when the status cannot be read or the subscription failed", async () => {
    const lost = vi.fn();
    subscribeScreenFrames("gamma", () => {}, lost);
    await flush();
    status = new Error("ipc gone");
    vi.advanceTimersByTime(STATUS_POLL_MS);
    await flush();
    expect(lost).toHaveBeenCalledTimes(1);

    subscribe = new Error("no such command");
    const lost2 = vi.fn();
    subscribeScreenFrames("gamma", () => {}, lost2);
    await flush();
    expect(lost2).toHaveBeenCalledTimes(1);
  });

  it("does nothing with the mode off (no subscription id) and after the pane's own stop", async () => {
    subscribe = null as unknown as number;
    const lost = vi.fn();
    subscribeScreenFrames("alpha", () => {}, lost);
    await flush();
    vi.advanceTimersByTime(STATUS_POLL_MS * 2);
    expect(polls()).toBe(0);
    subscribe = 9;
    const stop = subscribeScreenFrames("alpha", () => {}, lost);
    stop();
    await flush();
    vi.advanceTimersByTime(STATUS_POLL_MS * 2);
    await flush();
    expect(polls()).toBe(0);
    expect(lost).not.toHaveBeenCalled();
  });
});
