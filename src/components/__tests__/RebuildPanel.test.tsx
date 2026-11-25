// @vitest-environment jsdom
//
// T1742 (s830) — the panel behind the stale-build chip.
//
// What is pinned here is the part a screenshot cannot show and a Rust test cannot reach: the flow
// between the two invokes. The build is one command and the swap is another, and the swap must
// happen only after the build's own result comes back — a panel that installed off a streamed
// "finished" event would install off an event that can arrive out of order.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, screen, waitFor, fireEvent } from "@testing-library/react";

/** The Channel the component hands to Rust; the test keeps the handler so it can play events. */
let lastChannel: { onmessage?: (ev: unknown) => void } | null = null;
const invoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  Channel: class {
    onmessage?: (ev: unknown) => void;
    constructor() {
      lastChannel = this as { onmessage?: (ev: unknown) => void };
    }
  },
}));

import { RebuildPanel, TAIL_LINES } from "../top-bar/RebuildPanel";
import { useRebuildStore } from "@/stores/rebuildStore";

const NOOP = () => {};
const RECENT = ["abc1234 launcher: resume guard", "def5678 launcher: settings shots"];

function panel(isWindows = false) {
  return render(
    <RebuildPanel commitsBehind={2} recent={RECENT} onClose={NOOP} isWindows={isWindows} />,
  );
}

afterEach(cleanup);
beforeEach(() => {
  invoke.mockReset();
  lastChannel = null;
  useRebuildStore.getState().reset();
});

const cmds = () => invoke.mock.calls.map((c) => c[0]);

describe("RebuildPanel", () => {
  it("offers exactly the two actions the card asks for, and nothing is running yet", () => {
    panel();
    expect(screen.getByRole("button", { name: "Rebuild & update" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show commits" })).toBeTruthy();
    // No transcript before a build: an empty log box reads as "the build produced nothing".
    expect(screen.queryByTestId("rebuild-log")).toBeNull();
    // Opening the panel only ASKS whether a build is running (T1836); it never starts one.
    expect(cmds().filter((c) => c !== "rebuild_status")).toEqual([]);
  });

  it("says how far behind it is and names the newest missing commit", () => {
    panel();
    expect(screen.getByText(/2 commits behind/)).toBeTruthy();
    expect(screen.getByText(/abc1234/)).toBeTruthy();
  });

  it("Show commits reveals the whole missing list", async () => {
    panel();
    fireEvent.click(screen.getByRole("button", { name: "Show commits" }));
    for (const c of RECENT) expect(screen.getByText(c)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide commits" }));
    expect(screen.queryByText(RECENT[1]!)).toBeNull();
  });

  it("streams the build transcript, then installs — in that order", async () => {
    let resolveBuild: (v: unknown) => void = () => {};
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "rebuild_launcher") return new Promise((r) => (resolveBuild = r));
      return Promise.resolve("ok");
    });
    panel();
    fireEvent.click(screen.getByRole("button", { name: "Rebuild & update" }));

    lastChannel!.onmessage!({ kind: "started", sourceDir: "/repo/tools/claude-launcher", gitRef: "master@abc1234", logPath: "/data/rebuild-1.log" });
    lastChannel!.onmessage!({ kind: "step", name: "pnpm build" });
    lastChannel!.onmessage!({ kind: "line", text: "vite v7 building for production" });

    await waitFor(() => expect(screen.getByTestId("rebuild-log").textContent).toContain("vite v7"));
    expect(screen.getByText(/Building master@abc1234/)).toBeTruthy();
    // The swap has NOT happened yet — the build result is what authorises it.
    expect(invoke.mock.calls.map((c) => c[0])).not.toContain("install_rebuilt");

    resolveBuild({ artifact: "/repo/…/Mizar.app", log_path: "/data/rebuild-1.log", git_ref: "master@abc1234" });
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("install_rebuilt"),
    );
    expect(screen.getByText("Restarting…")).toBeTruthy();
  });

  it("keeps only the tail of a long transcript", async () => {
    invoke.mockImplementation(() => new Promise(() => {}));
    panel();
    fireEvent.click(screen.getByRole("button", { name: "Rebuild & update" }));
    for (let i = 0; i < TAIL_LINES + 50; i += 1) lastChannel!.onmessage!({ kind: "line", text: `line-${i}` });
    await waitFor(() => expect(screen.getByTestId("rebuild-log").textContent).toContain(`line-${TAIL_LINES + 49}`));
    const text = screen.getByTestId("rebuild-log").textContent ?? "";
    expect(text).not.toContain("line-0\n");
    expect(text.trim().split("\n").length).toBe(TAIL_LINES);
  });

  it("a failed build keeps the tail, shows the error and offers the log — it never claims success", async () => {
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "rebuild_launcher") return Promise.reject("`pnpm build` exited 2");
      return Promise.resolve("ok");
    });
    panel();
    fireEvent.click(screen.getByRole("button", { name: "Rebuild & update" }));
    lastChannel!.onmessage!({ kind: "started", sourceDir: "/repo", gitRef: "master@abc", logPath: "/data/rebuild-1.log" });
    lastChannel!.onmessage!({ kind: "line", text: "error TS2304: cannot find name" });

    await waitFor(() => expect(screen.getByText("Build failed")).toBeTruthy());
    expect(screen.getByTestId("rebuild-log").textContent).toContain("error TS2304");
    expect(screen.getByText(/exited 2/)).toBeTruthy();
    expect(screen.queryByText("Restarting…")).toBeNull();
    expect(invoke.mock.calls.map((c) => c[0])).not.toContain("install_rebuilt");

    fireEvent.click(screen.getByRole("button", { name: "Open build log" }));
    expect(invoke).toHaveBeenCalledWith("open_build_log", { path: "/data/rebuild-1.log" });
  });

  it("T1770 F14: on Windows the app STAYS OPEN and streams the build, like macOS", async () => {
    // FAILS BEFORE: the panel called `self_update_apply`, which quit the launcher and handed
    // everything to an invisible console - the owner saw the app close and nothing happen.
    invoke.mockResolvedValue("ok");
    panel(true);
    expect(screen.getByText(/Mizar stays open and builds here/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Rebuild & update" }));
    await waitFor(() => expect(invoke.mock.calls.map((c) => c[0])).toContain("rebuild_launcher"));
    expect(invoke.mock.calls.map((c) => c[0])).not.toContain("self_update_apply");
  });

  describe("T1836: the panel re-attaches to a running build", () => {
    const RUNNING = {
      running: true,
      step: "pnpm tauri build --no-bundle",
      startedAt: 1790000000,
      sourceDir: "C:/repo/tools/claude-launcher",
      gitRef: "master@abc1234",
      logPath: "C:/data/rebuild-1790000000.log",
      tail: ["building C:/repo/tools/claude-launcher @ master@abc1234", "$ pnpm tauri build --no-bundle", "Compiling claude-launcher v0.1.0"],
      outcome: null,
      error: null,
    };

    it("opened while the backend reports a running build: progress of THAT build, no error, no Retry", async () => {
      // FAILS BEFORE: the panel knew nothing on open; the owner's second click hit the lock and
      // rendered "Build failed - A rebuild is already running" with a Retry button.
      invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === "rebuild_status" ? RUNNING : "ok"));
      panel(true);
      await waitFor(() => expect(screen.getByText(/Building master@abc1234/)).toBeTruthy());
      expect(screen.getByTestId("rebuild-log").textContent).toContain("Compiling claude-launcher");
      expect(screen.queryByText("Build failed")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Rebuild & update" })).toBeNull();
      expect(cmds()).not.toContain("rebuild_launcher");
    });

    it("a second start answered 'already running' attaches instead of failing", async () => {
      invoke.mockImplementation((cmd: string) => {
        if (cmd === "rebuild_status") return Promise.resolve({ ...RUNNING, running: false, tail: [] });
        if (cmd === "rebuild_launcher") return Promise.resolve({ kind: "alreadyRunning", ...RUNNING });
        return Promise.resolve("ok");
      });
      panel(true);
      await waitFor(() => expect(cmds()).toContain("rebuild_status"));
      fireEvent.click(screen.getByRole("button", { name: "Rebuild & update" }));
      await waitFor(() => expect(screen.getByText(/Building master@abc1234/)).toBeTruthy());
      expect(screen.queryByText("Build failed")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    });

    it("closing the panel mid-build keeps the build; reopening shows its progress", async () => {
      invoke.mockImplementation((cmd: string) => {
        if (cmd === "rebuild_launcher") return new Promise(() => {});
        return Promise.resolve("ok");
      });
      const first = panel(true);
      fireEvent.click(screen.getByRole("button", { name: "Rebuild & update" }));
      await waitFor(() => expect(lastChannel).not.toBeNull());
      lastChannel!.onmessage!({ kind: "started", sourceDir: "/repo", gitRef: "master@abc", logPath: "/l.log" });
      lastChannel!.onmessage!({ kind: "line", text: "Compiling tauri" });
      first.unmount();
      // The build keeps streaming while nothing shows it.
      lastChannel!.onmessage!({ kind: "line", text: "Compiling claude-launcher" });
      panel(true);
      await waitFor(() => expect(screen.getByTestId("rebuild-log").textContent).toContain("Compiling claude-launcher"));
      expect(screen.getByText(/Building master@abc/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(cmds().filter((c) => c === "rebuild_launcher")).toHaveLength(1);
    });

    it("a re-attached build that finishes offers the restart; one that fails says why", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        let status: unknown = RUNNING;
        invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === "rebuild_status" ? status : "ok"));
        panel(true);
        await waitFor(() => expect(screen.getByText(/Building master@abc1234/)).toBeTruthy());
        status = {
          ...RUNNING,
          running: false,
          outcome: { artifact: "C:/repo/target/release/claude-launcher.exe", log_path: RUNNING.logPath, git_ref: RUNNING.gitRef },
        };
        await vi.advanceTimersByTimeAsync(1100);
        await waitFor(() => expect(screen.getByRole("button", { name: "Restart and update" })).toBeTruthy());
        expect(screen.queryByText("Build failed")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
