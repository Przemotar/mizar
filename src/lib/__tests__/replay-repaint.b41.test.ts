// B41 (owner report 2026-10-01 09:21): after a launcher update a session idle for hours showed a
// running turn until the raw terminal was opened. The re-attached pane replays a backlog that starts
// mid-stream (2 MB cap) at today's size; Claude Code repaints differentially, so the replayed
// buffer kept an old spinner nobody erased. A replay that wrote anything is followed by ONE full
// redraw (the resize the raw terminal happened to cause).
//
// FAILS BEFORE: nothing asked for a redraw after a replay.
import { describe, it, expect, vi } from "vitest";
import { scheduleReplayRepaint, REPLAY_REPAINT_DELAY_MS } from "../pty-repaint";

describe("B41 - one redraw after a backlog replay", () => {
  it("THE CASE: a non-empty replay asks Claude Code to redraw once, after the delay", async () => {
    vi.useFakeTimers();
    const repaint = vi.fn(async () => undefined);
    scheduleReplayRepaint(512_000, repaint);
    expect(repaint).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(REPLAY_REPAINT_DELAY_MS);
    expect(repaint).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(repaint).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("a fresh session (nothing replayed) is not resized", async () => {
    vi.useFakeTimers();
    const repaint = vi.fn(async () => undefined);
    scheduleReplayRepaint(0, repaint);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(repaint).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("a pane closed before the delay does not resize a session it no longer shows", async () => {
    vi.useFakeTimers();
    const repaint = vi.fn(async () => undefined);
    const cancel = scheduleReplayRepaint(4096, repaint);
    cancel();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(repaint).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("the component calls it after the replay, and cancels it on unmount", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(__dirname, "..", "..", "components", "terminal", "PtyLiveStatus.tsx"), "utf8");
    expect(src).toMatch(/cancelReplayRepaint = scheduleReplayRepaint\(replayedBytes/);
    expect(src).toMatch(/cancelled = true;\s+cancelReplayRepaint\(\);/);
  });
});
