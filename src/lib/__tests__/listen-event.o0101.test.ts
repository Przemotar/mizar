// O0101 (his pick 27.11: one listenEvent; E25, one owner per concern): listenEvent's stop works at
// once - a stop before the listener attached drops it the moment it does, so no caller guards it.
import { describe, expect, it, vi } from "vitest";

const unlisten = vi.fn();
let attach: ((fn: () => void) => void) | null = null;
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => new Promise<() => void>((res) => (attach = res)),
}));

import { listenEvent, syncStop } from "@/lib/ipc/events";

describe("O0101 - one listenEvent with a stop that works at once", () => {
  it("stopped before the listener attached: it is dropped the moment it attaches", async () => {
    const stop = listenEvent("alpha", () => {});
    await vi.waitFor(() => expect(attach).not.toBeNull());
    stop();
    attach!(unlisten);
    await expect(stop.ready).resolves.toBe(true);
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("stopped after it attached: unlistens at once, once", async () => {
    const un = vi.fn();
    const stop = syncStop(Promise.resolve(un));
    await stop.ready;
    stop();
    stop();
    expect(un).toHaveBeenCalledTimes(1);
  });

  it("a subscription that fails says so through ready and onError, and its stop is harmless", async () => {
    const onError = vi.fn();
    const stop = syncStop(Promise.reject(new Error("no event bus")), onError);
    await expect(stop.ready).resolves.toBe(false);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(() => stop()).not.toThrow();
  });
});
