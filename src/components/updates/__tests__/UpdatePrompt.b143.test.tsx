// @vitest-environment jsdom
//
// B143 (owner 2026-10-13: "polish the user's update path"): the update prompt he picked of three -
// Background: the release downloads by itself and the chip offers the restart.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";

const updateCheck = vi.fn();
const updateDownload = vi.fn();
const updateApply = vi.fn();
vi.mock("@/lib/release-updates", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  updateCheck: () => updateCheck(),
  updateDownload: (cb: (ev: unknown) => void) => updateDownload(cb),
  updateApply: () => updateApply(),
}));
const askBeforeInterrupting = vi.fn();
vi.mock("@/lib/interrupt-guard", () => ({
  askBeforeInterrupting: (...a: unknown[]) => askBeforeInterrupting(...a),
}));
const liveWorkingPanes = vi.fn(() => [] as unknown[]);
vi.mock("@/lib/update-busy", () => ({
  liveWorkingPanes: () => liveWorkingPanes(),
}));

import { ReleaseUpdateChip } from "../UpdatePrompt";
import {
  startAutoCheck,
  useReleaseUpdateStore,
} from "@/stores/releaseUpdateStore";
import { AUTO_CHECK_DELAY_MS } from "@/lib/release-updates";

const NOTES =
  "### Fixed\n- **The update failed on macOS**: at the end of the build (B139).";
const available = (version = "0.2.0") => ({
  kind: "available",
  current: "0.1.52",
  version,
  notes: NOTES,
  date: null,
});

beforeEach(() => {
  window.localStorage.clear();
  useReleaseUpdateStore.setState({
    phase: "idle",
    current: null,
    version: null,
    notes: null,
    date: null,
    error: null,
    downloaded: 0,
    total: null,
    channels: { release: true, source: false },
  });
  updateCheck.mockReset();
  updateDownload.mockReset();
  updateApply.mockReset();
  askBeforeInterrupting.mockReset();
  liveWorkingPanes.mockReturnValue([]);
});
afterEach(cleanup);

describe("B143 Background: downloads by itself, then one restart", () => {

  it("the automatic check that finds a release downloads it and the chip says Restart to update", async () => {
    vi.useFakeTimers();
    try {
      updateCheck.mockResolvedValue(available());
      updateDownload.mockResolvedValue("0.2.0");
      render(<ReleaseUpdateChip />);
      const stop = startAutoCheck();
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAY_MS);
      stop();
    } finally {
      vi.useRealTimers();
    }
    expect(updateDownload).toHaveBeenCalledTimes(1);
    expect(useReleaseUpdateStore.getState().phase).toBe("ready");
    // B236 (F3): one word in the footer chip; the full sentence is its tooltip
    expect(screen.getByTestId("release-update-chip").textContent).toBe("Restart");
    expect(screen.getByTestId("release-update-chip").getAttribute("title")).toMatch(/Restart to update/);
  });

  it("a background download that fails puts the offer back, with nothing on screen about it", async () => {
    useReleaseUpdateStore.setState({
      phase: "available",
      version: "0.2.0",
      current: "0.1.52",
    });
    updateDownload.mockRejectedValue(new Error("network"));
    await act(() => useReleaseUpdateStore.getState().download({ quiet: true }));
    expect(useReleaseUpdateStore.getState()).toMatchObject({
      phase: "available",
      error: null,
    });
  });

  it("a re-check never throws away a download that is ready", async () => {
    useReleaseUpdateStore.setState({ phase: "ready", version: "0.2.0" });
    await act(() => useReleaseUpdateStore.getState().check());
    expect(updateCheck).not.toHaveBeenCalled();
    expect(useReleaseUpdateStore.getState().phase).toBe("ready");
  });

  it("Restart to update installs; with a session working it asks first, and Cancel installs nothing", async () => {
    useReleaseUpdateStore.setState({
      phase: "ready",
      version: "0.2.0",
      current: "0.1.52",
      notes: NOTES,
    });
    render(<ReleaseUpdateChip />);
    fireEvent.click(screen.getByTestId("release-update-chip"));
    liveWorkingPanes.mockReturnValue([{ id: "p1" }]);
    askBeforeInterrupting.mockResolvedValue("cancel");
    fireEvent.click(screen.getByTestId("update-primary"));
    await waitFor(() => expect(askBeforeInterrupting).toHaveBeenCalled());
    expect(updateApply).not.toHaveBeenCalled();

    liveWorkingPanes.mockReturnValue([]);
    updateApply.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByTestId("update-primary"));
    await waitFor(() => expect(updateApply).toHaveBeenCalledTimes(1));
    expect(useReleaseUpdateStore.getState().phase).toBe("installing");
  });
});

describe("B143 the chip and its popover", () => {
  it("the chip opens a popover with the notes and Download update; Escape closes it", () => {
    useReleaseUpdateStore.setState({
      phase: "available",
      version: "0.2.0",
      current: "0.1.52",
      notes: NOTES,
    });
    render(<ReleaseUpdateChip />);
    expect(screen.getByTestId("release-update-chip").textContent).toBe(
      "v0.2.0",
    );
    fireEvent.click(screen.getByTestId("release-update-chip"));
    const pop = screen.getByTestId("update-popover");
    expect(pop.textContent).toContain("The update failed on macOS");
    expect(screen.getByTestId("update-primary").textContent).toBe(
      "Download update",
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("update-popover")).toBeNull();
  });

  it("no release on offer, no chip", () => {
    useReleaseUpdateStore.setState({ phase: "current", version: null });
    render(<ReleaseUpdateChip />);
    expect(screen.queryByTestId("release-update-chip")).toBeNull();
  });
});
