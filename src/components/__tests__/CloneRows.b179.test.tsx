// @vitest-environment jsdom
//
// B179 (owner 2026-10-14, mockup A + B's finish sweep): a clone from GitHub as an entry at the top
// of Projects - its progress, a status under it on a click, the finish moment, then the project
// row; a failure keeps the entry with the reason, Retry and Remove.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

const m = vi.hoisted(() => ({ cloneRepo: vi.fn(), cloneCancel: vi.fn(), add: vi.fn(), place: vi.fn(), openTab: vi.fn(), root: vi.fn() }));
vi.mock("@/lib/tauri", () => ({
  cloneRepo: (...a: unknown[]) => m.cloneRepo(...a),
  cloneCancel: (...a: unknown[]) => m.cloneCancel(...a),
  addProject: (...a: unknown[]) => m.add(...a),
}));
vi.mock("@/lib/project-added", () => ({ placeNewProject: (...a: unknown[]) => m.place(...a) }));
vi.mock("@/stores/tabsStore", () => ({ useTabsStore: { getState: () => ({ openTab: (...a: unknown[]) => m.openTab(...a) }) } }));
vi.mock("@/lib/new-projects-root", () => ({ readNewProjectsRoot: () => m.root() }));

import { CloneRows } from "../sidebar/CloneRows";
import { CLONE_FINISH_MS, CLONE_LANDING_MS, useClonesStore } from "@/stores/clonesStore";

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

let emit: (ev: unknown) => void = () => {};
let run = deferred<unknown>();
beforeEach(() => {
  vi.useFakeTimers();
  for (const f of Object.values(m)) f.mockReset();
  useClonesStore.setState({ jobs: [], landing: [] });
  run = deferred<unknown>();
  m.cloneRepo.mockImplementation((_id: string, _r: string, _p: unknown, _o: unknown, on: (ev: unknown) => void) => {
    emit = on;
    return run.promise;
  });
  m.cloneCancel.mockResolvedValue(true);
  m.add.mockResolvedValue({ id: "delta-docs", label: "delta-docs" });
  m.place.mockResolvedValue(undefined);
  m.openTab.mockResolvedValue(undefined);
  m.root.mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const start = () => act(() => void useClonesStore.getState().start("acme/delta-docs", "delta-docs", null, null));
const row = () => screen.getByTestId("clone-row");

describe("B179: the clone entry in Projects", () => {
  it("shows a running entry with its percentage and the line under it", () => {
    render(<CloneRows />);
    start();
    expect(row().dataset.state).toBe("running");
    expect(row().textContent).toContain("delta-docs");
    expect(screen.queryByTestId("clone-percent"), "no number before git reports one").toBeNull();
    act(() => emit({ kind: "progress", phase: "Receiving objects", percent: 45, size: "916.46 MiB", speed: "32.52 MiB/s" }));
    expect(screen.getByTestId("clone-percent").textContent).toBe("45%");
    expect((row().querySelector(".lc-sb-clone-line i") as HTMLElement).style.transform).toBe("scaleX(0.45)");
  });

  it("a click opens the status under it, with a visible Cancel that cancels this run", () => {
    render(<CloneRows />);
    start();
    act(() => emit({ kind: "progress", phase: "Receiving objects", percent: 45, size: "916.46 MiB", speed: "32.52 MiB/s" }));
    expect(screen.queryByTestId("clone-status")).toBeNull();
    fireEvent.click(row());
    expect(row().getAttribute("aria-expanded")).toBe("true");
    const status = screen.getByTestId("clone-status").textContent ?? "";
    expect(screen.getByTestId("clone-phase").textContent).toBe("Receiving objects · 45%");
    expect(status.match(/916\.46 MiB/g), "the size once").toHaveLength(1);
    expect(status).toContain("acme/delta-docs");
    expect(status).toContain("32.52 MiB/s");
    fireEvent.click(screen.getByTestId("clone-cancel"));
    expect(m.cloneCancel).toHaveBeenCalledWith(m.cloneRepo.mock.calls[0][0]);
    fireEvent.click(row());
    expect(screen.queryByTestId("clone-status")).toBeNull();
  });

  it("a cancelled run leaves no entry", async () => {
    render(<CloneRows />);
    start();
    await act(async () => run.resolve({ kind: "cancelled" }));
    expect(screen.queryByTestId("clone-row")).toBeNull();
  });

  it("done: the finish plays, then the project is added and lands with its dot popping in", async () => {
    render(<CloneRows />);
    start();
    await act(async () => run.resolve({ kind: "done", path: "/mock/Projects/delta-docs", name: "delta-docs" }));
    expect(row().dataset.state).toBe("done");
    expect(row().querySelector(".lc-sb-clone-check")).toBeTruthy();
    expect(row().querySelector(".lc-sb-clone-sweep")).toBeTruthy();
    expect(m.add, "the project row would sit beside the entry during the finish").not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(CLONE_FINISH_MS));
    expect(m.add).toHaveBeenCalledWith({ path: "/mock/Projects/delta-docs", label: "delta-docs" });
    expect(m.place).toHaveBeenCalledWith({ id: "delta-docs", label: "delta-docs" });
    expect(m.openTab, "B195: a landed clone only joins the list").not.toHaveBeenCalled();
    expect(screen.queryByTestId("clone-row")).toBeNull();
    expect(useClonesStore.getState().landing).toEqual(["delta-docs"]);
    act(() => void vi.advanceTimersByTime(CLONE_LANDING_MS));
    expect(useClonesStore.getState().landing).toEqual([]);
  });

  it("failed: a red dot, 'failed', and the status open with the reason, Retry and Remove", async () => {
    render(<CloneRows />);
    start();
    await act(async () =>
      run.resolve({ kind: "failed", reason: "network", message: "fatal: unable to access: Could not resolve host: github.com" }),
    );
    expect(row().dataset.state).toBe("failed");
    expect(row().textContent).toContain("failed");
    expect(row().querySelector(".lc-sb-clone-dot.is-failed")).toBeTruthy();
    const status = screen.getByTestId("clone-status").textContent ?? "";
    expect(status).toContain("Could not clone acme/delta-docs");
    expect(status).toContain("Could not resolve host");
    expect(status).toContain("Check the connection, then Retry");

    run = deferred<unknown>();
    fireEvent.click(screen.getByTestId("clone-retry"));
    expect(m.cloneRepo).toHaveBeenCalledTimes(2);
    expect(m.cloneRepo.mock.calls[1][0], "a Retry is a new run").not.toBe(m.cloneRepo.mock.calls[0][0]);
    expect(row().dataset.state).toBe("running");
  });

  it("an auth failure while signed in names the refused account, never 'sign in'", async () => {
    render(<CloneRows />);
    act(() => void useClonesStore.getState().start("acme/delta-docs", "delta-docs", null, null, "mock-user"));
    await act(async () => run.resolve({ kind: "failed", reason: "auth", message: "remote: Repository not found." }));
    const text = screen.getByTestId("clone-status").textContent ?? "";
    expect(text).toContain("GitHub refused the signed-in account (mock-user)");
    expect(text).not.toContain("Sign in");
  });

  it("an auth failure while not signed in says sign in; Remove clears the entry", async () => {
    render(<CloneRows />);
    start();
    await act(async () => run.resolve({ kind: "failed", reason: "auth", message: "remote: Repository not found." }));
    expect(screen.getByTestId("clone-status").textContent).toContain("Sign in to GitHub in Add project, then Retry.");
    fireEvent.click(screen.getByTestId("clone-remove"));
    expect(screen.queryByTestId("clone-row")).toBeNull();
  });

  it("cloned but not added: the entry says so instead of vanishing", async () => {
    m.add.mockRejectedValue(new Error("the list is read-only"));
    render(<CloneRows />);
    start();
    await act(async () => run.resolve({ kind: "done", path: "/mock/Projects/delta-docs", name: "delta-docs" }));
    await act(async () => void vi.advanceTimersByTime(CLONE_FINISH_MS));
    expect(row().dataset.state).toBe("failed");
    expect(screen.getByTestId("clone-status").textContent).toContain("could not be added: the list is read-only");
  });

  // ---- B179 review ----
  it("the same repository into the same folder twice opens the running entry, not a second run", () => {
    render(<CloneRows />);
    start();
    start();
    expect(m.cloneRepo).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId("clone-row")).toHaveLength(1);
    expect(screen.getByTestId("clone-status")).toBeTruthy();
  });

  it("the entry stays until its project row is in place (no frame with neither)", async () => {
    const placed = deferred<void>();
    m.place.mockReturnValue(placed.promise);
    render(<CloneRows />);
    start();
    await act(async () => run.resolve({ kind: "done", path: "/p/delta-docs", name: "delta-docs" }));
    await act(async () => void vi.advanceTimersByTime(CLONE_FINISH_MS));
    expect(screen.getByTestId("clone-row"), "the list is being refreshed").toBeTruthy();
    await act(async () => placed.resolve());
    expect(screen.queryByTestId("clone-row")).toBeNull();
    expect(m.openTab).not.toHaveBeenCalled();
  });

  it("a Retry is a new run whose answer the entry shows; Remove then clears it", async () => {
    render(<CloneRows />);
    start();
    const first = run;
    await act(async () => first.resolve({ kind: "failed", reason: "network", message: "x" }));
    run = deferred<unknown>();
    fireEvent.click(screen.getByTestId("clone-retry"));
    const second = run;
    fireEvent.click(row());
    await act(async () => second.resolve({ kind: "failed", reason: "network", message: "second" }));
    expect(screen.getByTestId("clone-status").textContent).toContain("second");
    fireEvent.click(screen.getByTestId("clone-remove"));
    expect(screen.queryByTestId("clone-row")).toBeNull();
  });

  it("Retry reads the projects root again when he had not picked a folder", async () => {
    render(<CloneRows />);
    start();
    await act(async () => run.resolve({ kind: "failed", reason: "other", message: "No folder to clone into: set the projects root in Settings." }));
    m.root.mockReturnValue("/mock/Work");
    run = deferred<unknown>();
    fireEvent.click(screen.getByTestId("clone-retry"));
    expect(m.cloneRepo.mock.calls[1].slice(1, 4)).toEqual(["acme/delta-docs", null, "/mock/Work"]);
  });
});
