// @vitest-environment jsdom
// E13 / Perf A: the panes read git status and subagents when something changed, never on a clock
// (27.11 on his running exe: 4.4 IPC calls/s and ~1.6 git processes/s with nothing happening).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
// the Rust watcher's `projects-changed` event, as the app's one listener receives it
const rust = vi.hoisted(() => ({ emit: (_payload: { sessions: string[]; subagents: string[] }) => {} }));
vi.mock("@/lib/tauri", () => ({
  listenEvent: (_name: string, handler: (p: { sessions: string[]; subagents: string[] }) => void) => {
    rust.emit = handler;
    return Object.assign(() => {}, { ready: Promise.resolve(true) });
  },
  gitStatusDir: (workingDir: string) => invoke("git_status_dir", { workingDir }),
}));

import { watchGitStatus } from "@/lib/git-status-feed";

/** git-status-feed's gap: at most one read of a folder per 30 s while its sessions keep writing. */
const MIN_GAP_MS = 30_000;
import { onSessionChange } from "@/lib/session-change";

const sessionsChanged = (sessions: string[], subagents: string[] = []) => rust.emit({ sessions, subagents });

const STATUS = { branch: "main", modified: 1, added: 0, is_worktree: false };
const gitCalls = () => invoke.mock.calls.filter((c) => c[0] === "git_status_dir").length;
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  invoke.mockResolvedValue(STATUS);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("E13 Perf A: git status on change", () => {
  it("reads once when a pane mounts and never again while nothing changes", async () => {
    const seen = vi.fn();
    const stop = watchGitStatus("/mock/alpha", "s1", seen);
    await flush();
    expect(gitCalls()).toBe(1);
    expect(seen).toHaveBeenCalledWith(STATUS);
    // ten idle minutes: a poll on a clock would have run 60 times
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(gitCalls()).toBe(1);
    stop();
  });

  it("a change of the pane's session reads again; a stream of changes reads at most once per gap, the last one included", async () => {
    const stop = watchGitStatus("/mock/alpha", "s1", () => {});
    await flush();
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
    sessionsChanged(["s1"]);
    await flush();
    expect(gitCalls()).toBe(2);
    for (let i = 0; i < 9; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      sessionsChanged(["s1"]);
    }
    expect(gitCalls()).toBe(2);
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
    expect(gitCalls()).toBe(3);
    // another session's change is not this pane's
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
    sessionsChanged(["other"]);
    await flush();
    expect(gitCalls()).toBe(3);
    stop();
  });

  it("panes in one folder share one read, and one git status runs at a time", async () => {
    let release: (v: unknown) => void = () => {};
    invoke.mockImplementation(() => new Promise((r) => (release = r)));
    const a = vi.fn();
    const b = vi.fn();
    const stopA = watchGitStatus("/mock/alpha", "s1", a);
    const stopB = watchGitStatus("/mock/alpha", "s2", b);
    const stopC = watchGitStatus("/mock/beta", "s3", () => {});
    await flush();
    expect(gitCalls()).toBe(1);
    release(STATUS);
    await flush();
    expect(a).toHaveBeenCalledWith(STATUS);
    expect(b).toHaveBeenCalledWith(STATUS);
    expect(gitCalls()).toBe(2); // beta only after alpha finished
    release(STATUS);
    await flush();
    stopA();
    stopB();
    stopC();
  });

  it("the window coming back reads again (his editor, his terminal)", async () => {
    const stop = watchGitStatus("/mock/alpha", "s1", () => {});
    await flush();
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(gitCalls()).toBe(2);
    stop();
  });
});

describe("E13 Perf A: subagents on change", () => {
  it("a subagent's change reaches only the subagent readers of that session", () => {
    const sub = vi.fn();
    const any = vi.fn();
    const stopSub = onSessionChange("s1", sub, { subagentsOnly: true });
    const stopAny = onSessionChange("s1", any);
    sessionsChanged(["s1"], []); // the parent transcript grew
    expect(sub).not.toHaveBeenCalled();
    expect(any).toHaveBeenCalledTimes(1);
    sessionsChanged(["s1"], ["s1"]); // a subagent wrote
    expect(sub).toHaveBeenCalledTimes(1);
    expect(any).toHaveBeenCalledTimes(2);
    stopSub();
    stopAny();
  });

  it("a reader with a gap reads at once, then at most once per gap, and the last change is read", async () => {
    const read = vi.fn();
    const stop = onSessionChange("s1", read, { minGapMs: 30_000 });
    sessionsChanged(["s1"]);
    expect(read).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      sessionsChanged(["s1"]); // a working session writes every second
    }
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(2);
    stop();
  });

  it("a change while the window is hidden is read once when it shows", () => {
    const sub = vi.fn();
    const stop = onSessionChange("s1", sub, { subagentsOnly: true });
    const vis = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange")); // the page hides (I0048: app-hidden hears it)
    sessionsChanged(["s1"], ["s1"]);
    sessionsChanged(["s1"], ["s1"]);
    expect(sub).not.toHaveBeenCalled();
    vis.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(sub).toHaveBeenCalledTimes(1);
    vis.mockRestore();
    stop();
  });
});
