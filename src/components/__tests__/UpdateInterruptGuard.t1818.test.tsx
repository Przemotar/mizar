// @vitest-environment jsdom
//
// T1818 (report: sessions pause when the launcher is closed) - on Windows every `claude` is the
// launcher's child, so an Update (and the window's close button) ends the turn and its subagents.
// Pinned here: busy panes -> the three-way ask with the right count; idle -> no ask at all;
// "Wait until they finish" -> the restart happens only after the LAST pane idles.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, screen, fireEvent, act } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  Channel: class {
    onmessage?: (ev: unknown) => void;
  },
}));

import { RebuildPanel } from "../top-bar/RebuildPanel";
import { ConfirmHost } from "../modals/ConfirmHost";
import { IdleWaitChip } from "../shell/IdleWaitChip";
import { DirectHostBanner } from "../app/DirectHostBanner";
import { useConfirmStore } from "@/stores/confirmStore";
import { useIdleWaitStore, POLL_MS, SETTLE_POLLS } from "@/stores/idleWaitStore";
import { useRebuildStore } from "@/stores/rebuildStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { usePaneActivityStore, type PaneActivity } from "@/stores/paneActivityStore";
import { usePtyAgentsStore } from "@/stores/ptyAgentsStore";
import { askBeforeInterrupting } from "@/lib/interrupt-guard";

const T0 = 1_800_000_000_000;

function tab(id: string, label: string): Tab {
  return {
    tabId: id,
    label,
    status: "ready",
    session: { session_id: `s-${id}`, working_dir: "/tmp", agent_id: "a" },
  } as unknown as Tab;
}

/** A turn in progress: activity after the last end-turn (derivePaneState -> busy). */
const busy = (): PaneActivity => ({ lastActivityTs: Date.now(), lastEndTurnTs: Date.now() - 10_000, lastUserInputTs: Date.now() - 20_000 });
/** The turn ended a few seconds ago (markEndTurn sets both timestamps equal; a chunk under 500 ms
 *  old would still read as busy). */
const ended = (): PaneActivity => ({ lastActivityTs: Date.now() - 3000, lastEndTurnTs: Date.now() - 3000, lastUserInputTs: Date.now() - 20_000 });

function setPanes(activity: Record<string, PaneActivity>) {
  usePaneActivityStore.setState({ byTab: activity });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  invoke.mockReset();
  useConfirmStore.setState({ pending: null });
  useIdleWaitStore.getState().cancel();
  // T1836: the rebuild lives in a store now, so one test's build must not leak into the next.
  useRebuildStore.getState().reset();
  useTabsStore.setState({ tabs: [tab("t1", "alpha"), tab("t2", "beta"), tab("t3", "gamma")] });
  usePtyAgentsStore.setState({ bySession: {} });
  setPanes({});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("askBeforeInterrupting", () => {
  it("busy panes -> a prompt naming the right count and the sessions", async () => {
    setPanes({ t1: busy(), t2: busy(), t3: ended() });
    const answer = askBeforeInterrupting("update");
    const pending = useConfirmStore.getState().pending!;
    expect(pending.message).toContain('2 sessions are working ("alpha", "beta")');
    expect(pending.choices!.map((c) => c.label)).toEqual(["Interrupt and update", "Wait until they finish"]);
    expect(pending.cancelLabel).toBe("Cancel");
    useConfirmStore.getState().settleChoice("wait");
    await expect(answer).resolves.toBe("wait");
  });

  it("a live subagent alone counts as working", async () => {
    setPanes({ t1: ended() });
    usePtyAgentsStore.setState({
      bySession: { "s-t1": { rows: [{ type: "general-purpose", activity: "working", elapsed: "3s", focused: false }], attachable: true, doneOnly: false, backgroundDialog: false } },
    } as never);
    void askBeforeInterrupting("close");
    expect(useConfirmStore.getState().pending!.message).toContain('1 session is working ("alpha"), with 1 subagent running');
  });

  it("idle panes -> no prompt at all", async () => {
    setPanes({ t1: ended(), t2: ended() });
    await expect(askBeforeInterrupting("update")).resolves.toBe("none");
    expect(useConfirmStore.getState().pending).toBeNull();
  });

  it("the three-way dialog keeps Cancel focused; Enter answers only the focused button", async () => {
    setPanes({ t1: busy() });
    const first = askBeforeInterrupting("update");
    render(<ConfirmHost />);
    expect(document.activeElement).toBe(screen.getByTestId("confirm-cancel"));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    await expect(first).resolves.toBe("cancel");

    const second = askBeforeInterrupting("update");
    await flush();
    screen.getByTestId("confirm-choice-interrupt").focus();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    await expect(second).resolves.toBe("interrupt");
  });

  it("Cancel and Esc resolve cancel", async () => {
    setPanes({ t1: busy() });
    const answer = askBeforeInterrupting("close");
    useConfirmStore.getState().settle(false);
    await expect(answer).resolves.toBe("cancel");
  });
});

describe("waitForIdle", () => {
  it("fires only after the LAST pane idles (and stays idle for the settle window)", async () => {
    setPanes({ t1: busy(), t2: busy() });
    let fired = false;
    void useIdleWaitStore.getState().waitForIdle("update").then((ok) => (fired = ok));
    expect(useIdleWaitStore.getState().pending).toEqual({ kind: "update", remaining: 2 });

    setPanes({ t1: ended(), t2: busy() });
    await vi.advanceTimersByTimeAsync(POLL_MS * (SETTLE_POLLS + 2));
    expect(fired).toBe(false);
    expect(useIdleWaitStore.getState().pending?.remaining).toBe(1);

    setPanes({ t1: ended(), t2: ended() });
    await vi.advanceTimersByTimeAsync(POLL_MS * (SETTLE_POLLS - 1));
    expect(fired).toBe(false);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fired).toBe(true);
    expect(useIdleWaitStore.getState().pending).toBeNull();
  });

  it("a pane that goes busy again inside the settle window restarts the count", async () => {
    setPanes({ t1: ended() });
    let fired = false;
    void useIdleWaitStore.getState().waitForIdle("close").then((ok) => (fired = ok));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    setPanes({ t1: busy() }); // a queued message started the next turn
    await vi.advanceTimersByTimeAsync(POLL_MS * SETTLE_POLLS);
    expect(fired).toBe(false);
  });

  it("cancel resolves false and never fires", async () => {
    setPanes({ t1: busy() });
    const done = useIdleWaitStore.getState().waitForIdle("close");
    render(<IdleWaitChip />);
    expect(screen.getByTestId("idle-wait-chip").textContent).toContain("Close waits for 1 working session");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect(done).resolves.toBe(false);
    expect(screen.queryByTestId("idle-wait-chip")).toBeNull();
  });
});

describe("RebuildPanel + Wait until they finish", () => {
  const OUTCOME = { artifact: "/x/launcher.exe", log_path: "/x/rebuild.log", git_ref: "master@abc" };

  it("builds now and restarts only after the last pane idles", async () => {
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === "rebuild_launcher" ? OUTCOME : "ok"));
    setPanes({ t1: busy(), t2: busy() });
    render(
      <>
        <ConfirmHost />
        <RebuildPanel commitsBehind={1} recent={["abc launcher: x"]} onClose={() => {}} isWindows />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Rebuild & update" }));
    await flush();
    expect(screen.getByText(/2 sessions are working/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("confirm-choice-wait"));
    await flush();
    await flush();

    const cmds = () => invoke.mock.calls.map((c) => c[0]);
    expect(cmds()).toContain("rebuild_launcher");
    expect(cmds()).not.toContain("install_rebuilt");
    expect(screen.getByTestId("rebuild-waiting").textContent).toContain("2 sessions finish");

    setPanes({ t1: ended(), t2: busy() });
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * (SETTLE_POLLS + 2)));
    expect(cmds()).not.toContain("install_rebuilt");

    setPanes({ t1: ended(), t2: ended() });
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * SETTLE_POLLS));
    expect(invoke).toHaveBeenCalledWith("install_rebuilt");
  });

  it("idle fleet -> no prompt, build and restart as before", async () => {
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === "rebuild_launcher" ? OUTCOME : "ok"));
    setPanes({ t1: ended() });
    render(
      <>
        <ConfirmHost />
        <RebuildPanel commitsBehind={1} recent={[]} onClose={() => {}} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Rebuild & update" }));
    await flush();
    await flush();
    await flush();
    expect(screen.queryByTestId("confirm-host")).toBeNull();
    expect(invoke).toHaveBeenCalledWith("install_rebuilt");
  });

  it("Interrupt and update -> restarts right after the build, no wait", async () => {
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === "rebuild_launcher" ? OUTCOME : "ok"));
    setPanes({ t1: busy() });
    render(
      <>
        <ConfirmHost />
        <RebuildPanel commitsBehind={1} recent={[]} onClose={() => {}} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Rebuild & update" }));
    await flush();
    fireEvent.click(screen.getByTestId("confirm-choice-interrupt"));
    await flush();
    await flush();
    await flush();
    expect(invoke).toHaveBeenCalledWith("install_rebuilt");
    expect(useIdleWaitStore.getState().pending).toBeNull();
  });
});

describe("DirectHostBanner (D-396)", () => {
  it("direct host -> the note, and Dismiss removes it", async () => {
    invoke.mockResolvedValue({ detached: false, degraded: false });
    render(<DirectHostBanner />);
    await flush();
    expect(invoke).toHaveBeenCalledWith("pty_host_status");
    // T1841: the note sits behind a top-bar chip.
    fireEvent.click(screen.getByTestId("direct-host-chip"));
    expect(screen.getByTestId("direct-host-banner").textContent).toContain(
      "On this system sessions do not survive closing Mizar",
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("direct-host-banner")).toBeNull();
  });

  it("detached host, or a status that cannot be read -> nothing", async () => {
    invoke.mockResolvedValue({ detached: true, degraded: false });
    render(<DirectHostBanner />);
    await flush();
    expect(screen.queryByTestId("direct-host-banner")).toBeNull();
    cleanup();
    invoke.mockRejectedValue("no tauri");
    render(<DirectHostBanner />);
    await flush();
    expect(screen.queryByTestId("direct-host-banner")).toBeNull();
  });
});
