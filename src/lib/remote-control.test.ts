// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

const writes: string[] = [];
let writeFails = false;
vi.mock("@/lib/tauri", () => ({
  writeSession: async (_sid: string, data: string) => {
    if (writeFails) throw new Error("no PTY for this session");
    writes.push(data);
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => true }));

import { isRemoteOn, joinRemoteControl, remoteControlBlock, sessionKey, useRemoteControlStore } from "./remote-control";
import { usePaneActivityStore } from "@/stores/paneActivityStore";

const S = { session_id: "s1", spawned_at: "2026-11-02T10:00:00Z" };
const tab = { tabId: "t1", status: "ready" as const, session: S };

describe("B433: Remote Control per session", () => {
  beforeEach(() => {
    writes.length = 0;
    writeFails = false;
    useRemoteControlStore.setState({ joined: {} });
    usePaneActivityStore.setState({ menuOpenByTab: {}, byTab: {} });
  });

  it("the guard: never with a menu on screen, while a turn runs, or before the session started", () => {
    const ok = { status: "ready" as const, menuOpen: false, paneState: "ready" as const, driving: false };
    expect(remoteControlBlock(ok)).toBeNull();
    expect(remoteControlBlock({ ...ok, paneState: "idle" })).toBeNull();
    expect(remoteControlBlock({ ...ok, menuOpen: true })).toMatch(/question or permission/);
    expect(remoteControlBlock({ ...ok, paneState: "busy" })).toMatch(/turn/);
    expect(remoteControlBlock({ ...ok, driving: true })).toMatch(/turn/);
    expect(remoteControlBlock({ ...ok, status: "spawning", paneState: "spawning" })).toMatch(/started/);
  });

  it("an open permission card stops the write - no CR reaches it", async () => {
    usePaneActivityStore.setState({ menuOpenByTab: { t1: true } });
    expect(await joinRemoteControl(tab)).toMatch(/question or permission/);
    expect(writes).toEqual([]);
    expect(isRemoteOn(S, useRemoteControlStore.getState().joined)).toBe(false);
  });

  it("the mark is recorded only after the write went through", async () => {
    writeFails = true;
    expect(await joinRemoteControl(tab)).toMatch(/no PTY/);
    expect(isRemoteOn(S, useRemoteControlStore.getState().joined)).toBe(false);
    writeFails = false;
    expect(await joinRemoteControl(tab)).toBeNull();
    expect(writes).toEqual(["/remote-control\r"]);
    expect(isRemoteOn(S, useRemoteControlStore.getState().joined)).toBe(true);
  });

  it("a resume of the same uuid is another session: the join does not carry over", () => {
    useRemoteControlStore.getState().join(sessionKey(S));
    expect(isRemoteOn({ ...S, spawned_at: "2026-11-02T12:00:00Z" }, useRemoteControlStore.getState().joined)).toBe(false);
    expect(isRemoteOn({ ...S, spawned_at: "x", remote_control: true }, {})).toBe(true);
    expect(isRemoteOn(null, {})).toBe(false);
  });
});
