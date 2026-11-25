// @vitest-environment jsdom
//
// T1843 installer card 2: Settings > Updates, one test per panel state. The rule under test is the
// quiet-failure one: an automatic check that cannot reach the feed changes nothing on screen, a
// manual one says "could not reach" and never "newest release".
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

import { UpdatesSection } from "../UpdatesSection";
import { ReleaseUpdateChip } from "../../updates/UpdatePrompt";
import {
  startAutoCheck,
  useReleaseUpdateStore,
} from "@/stores/releaseUpdateStore";
import {
  AUTO_CHECK_DELAY_MS,
  AUTO_CHECK_INTERVAL_MS,
  AUTO_CHECK_KEY,
  readAutoCheck,
} from "@/lib/release-updates";

const status = () =>
  screen.getByTestId("release-update-status").textContent ?? "";

beforeEach(() => {
  useReleaseUpdateStore.setState({
    phase: "idle",
    current: null,
    version: null,
    notes: null,
    error: null,
    failedInstall: undefined,
    downloaded: 0,
    total: null,
  });
  window.localStorage.clear();
  updateCheck.mockReset();
  updateDownload.mockReset();
  updateApply.mockReset();
  askBeforeInterrupting.mockReset();
  liveWorkingPanes.mockReturnValue([]);
});
afterEach(cleanup);

describe("Settings > Updates", () => {
  it("before any check says so", () => {
    render(<UpdatesSection />);
    expect(status()).toBe("Not checked yet");
  });

  it("an answered check with nothing newer reads 'newest release'", async () => {
    updateCheck.mockResolvedValue({ kind: "current", current: "0.2.0" });
    render(<UpdatesSection />);
    fireEvent.click(screen.getByText("Check for updates"));
    await waitFor(() => expect(status()).toBe("Up to date"));
    expect(screen.getByText("Installed: 0.2.0")).toBeTruthy();
    expect(screen.getByText("You are on the newest version.")).toBeTruthy();
  });

  it("E18 B614: an installer that did not leave its version behind is said after the restart", async () => {
    updateCheck.mockResolvedValue({ kind: "available", current: "0.2.0", version: "0.2.1", notes: null, date: null, failed_install: "0.2.1" });
    render(<UpdatesSection />);
    fireEvent.click(screen.getByText("Check for updates"));
    await waitFor(() => expect(screen.getByTestId("release-update-failed-install").textContent).toContain("The update to 0.2.1 did not install; 0.2.0 is still running"));
  });

  it("an unreachable feed on a manual check says so and offers Retry, never 'newest'", async () => {
    updateCheck.mockRejectedValue(new Error("connection refused"));
    render(<UpdatesSection />);
    fireEvent.click(screen.getByText("Check for updates"));
    await waitFor(() =>
      expect(status()).toMatch(
        /Could not reach the update server \(connection refused\)/,
      ),
    );
    expect(status()).not.toMatch(/Up to date/);
    expect(screen.queryByText("You are on the newest version.")).toBeNull();
    expect(screen.getByText("Try again")).toBeTruthy();
  });

  it("an unreachable feed on the AUTOMATIC check changes nothing on screen", async () => {
    updateCheck.mockRejectedValue(new Error("offline"));
    render(
      <>
        <UpdatesSection />
        <ReleaseUpdateChip />
      </>,
    );
    await act(() => useReleaseUpdateStore.getState().check({ quiet: true }));
    expect(status()).toBe("Not checked yet");
    expect(screen.queryByTestId("release-update-chip")).toBeNull();
  });

  it("a build without a key or feed says the channel is not configured, not 'newest'", async () => {
    updateCheck.mockResolvedValue({
      kind: "unconfigured",
      current: "0.1.0",
      reason: "no signing key in this build",
    });
    render(<UpdatesSection />);
    fireEvent.click(screen.getByText("Check for updates"));
    await waitFor(() =>
      expect(status()).toMatch(
        /no update feed \(no signing key\); nothing was checked/,
      ),
    );
  });

  // B143 (the maintainer's pick "Background"): the one flow is Download (and verify), then Restart to update.
  it("an available release shows version, notes, the download button and the top-bar chip", async () => {
    updateCheck.mockResolvedValue({
      kind: "available",
      current: "0.1.0",
      version: "0.2.0",
      notes: "Fixes.",
      date: null,
    });
    render(
      <>
        <UpdatesSection />
        <ReleaseUpdateChip />
      </>,
    );
    fireEvent.click(screen.getByText("Check for updates"));
    await waitFor(() => expect(status()).toBe("Mizar 0.2.0 is available"));
    expect(screen.getByTestId("update-notes").textContent).toBe("Fixes.");
    expect(screen.getByText("Download update")).toBeTruthy();
    expect(screen.getByTestId("release-update-chip").textContent).toContain(
      "v0.2.0",
    );
  });

  it("download shows its progress, then offers Restart to update", async () => {
    useReleaseUpdateStore.setState({
      phase: "available",
      version: "0.2.0",
      current: "0.1.0",
    });
    let emit: (ev: unknown) => void = () => {};
    let finish: () => void = () => {};
    updateDownload.mockImplementation((cb: (ev: unknown) => void) => {
      emit = cb;
      return new Promise<void>((r) => (finish = r));
    });
    render(<UpdatesSection />);
    fireEvent.click(screen.getByText("Download update"));
    await waitFor(() => expect(updateDownload).toHaveBeenCalled());
    act(() =>
      emit({ kind: "progress", downloaded: 5 * 1048576, total: 20 * 1048576 }),
    );
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "25",
    );
    expect(screen.getByTestId("update-progress").textContent).toContain(
      "5.0 MB of 20.0 MB",
    );
    await act(async () => finish());
    await waitFor(() => expect(screen.getByText("Restart to update")).toBeTruthy());
  });

  it("a refused signature ends in 'nothing was installed' and the running version stays", async () => {
    useReleaseUpdateStore.setState({
      phase: "available",
      version: "0.2.0",
      current: "0.1.0",
    });
    updateDownload.mockRejectedValue(
      new Error(
        "the download does not match this app's signing key (bad sig); nothing was installed",
      ),
    );
    render(<UpdatesSection />);
    fireEvent.click(screen.getByText("Download update"));
    await waitFor(() => expect(status()).toBe("The update did not install"));
    expect(screen.getByRole("alert").textContent).toMatch(
      /signing key.*nothing was installed.*current version keeps running/,
    );
  });

  it("with a session working, the restart asks first and Cancel installs nothing", async () => {
    useReleaseUpdateStore.setState({
      phase: "ready",
      version: "0.2.0",
      current: "0.1.0",
    });
    liveWorkingPanes.mockReturnValue([{ id: "p1" }]);
    askBeforeInterrupting.mockResolvedValue("cancel");
    render(<UpdatesSection />);
    fireEvent.click(screen.getByText("Restart to update"));
    await waitFor(() =>
      expect(askBeforeInterrupting).toHaveBeenCalledWith("update", [
        { id: "p1" },
      ]),
    );
    expect(updateApply).not.toHaveBeenCalled();
    expect(useReleaseUpdateStore.getState().phase).toBe("ready");
  });

  it("the automatic check is ON by default and the switch turns it off", () => {
    expect(readAutoCheck()).toBe(true);
    render(<UpdatesSection />);
    const sw = screen.getByRole("switch", {
      name: "Check for updates automatically",
    });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    expect(window.localStorage.getItem(AUTO_CHECK_KEY)).toBe("false");
    expect(readAutoCheck()).toBe(false);
  });

  it("the automatic check runs after start-up and on the interval, and not when switched off", async () => {
    vi.useFakeTimers();
    try {
      updateCheck.mockResolvedValue({ kind: "current", current: "0.1.0" });
      const stop = startAutoCheck();
      expect(updateCheck).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAY_MS);
      expect(updateCheck).toHaveBeenCalledTimes(1);
      window.localStorage.setItem(AUTO_CHECK_KEY, "false");
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_INTERVAL_MS);
      expect(updateCheck).toHaveBeenCalledTimes(1);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
