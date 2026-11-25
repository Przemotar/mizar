// @vitest-environment jsdom
//
// T1843 installer card 3: a copy shows only the update channels `update_channels` resolved (Rust
// `resolve_channels`, cargo-tested per row). A stranger's install (no source checkout) sees the
// release row and nothing about building from source; a build running from its own checkout sees
// no release row.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

const updateChannels = vi.fn();
const updateCheck = vi.fn();
vi.mock("@/lib/release-updates", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  updateChannels: () => updateChannels(),
  updateCheck: () => updateCheck(),
}));
vi.mock("@/lib/use-build-freshness", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  // The hook's own gate is covered below through the store; here only the button matters.
  useBuildFreshness: () => ({ status: "fresh", commits_behind: 0, recent: [] }),
  // B236 (F19): the footer reads the same answer through the hook that can also ask again
  useBuildFreshnessCheck: () => ({ freshness: { status: "fresh", commits_behind: 0, recent: [] }, recheck: () => {} }),
}));

import { UpdatesSection } from "../UpdatesSection";
import { AppBar } from "../../top-bar/AppBar";
import { startAutoCheck, useReleaseUpdateStore } from "@/stores/releaseUpdateStore";
import { AUTO_CHECK_DELAY_MS } from "@/lib/release-updates";

beforeEach(() => {
  useReleaseUpdateStore.setState({ phase: "idle", channels: null });
  updateChannels.mockReset();
  updateCheck.mockReset();
  window.localStorage.clear();
});
afterEach(cleanup);

async function renderWith(channels: { release: boolean; source: boolean }) {
  updateChannels.mockResolvedValue(channels);
  render(
    <>
      <UpdatesSection />
      <AppBar onOpenSettings={() => {}} />
    </>,
  );
  await screen.findByText(channels.release ? "Release updates" : "Build from source");
}

describe("update channels in the UI", () => {
  it("a stranger (release only) sees release updates and no source row or freshness button", async () => {
    await renderWith({ release: true, source: false });
    expect(screen.getByText("Release updates")).toBeTruthy();
    expect(screen.queryByTestId("source-channel-note")).toBeNull();
    // B155: the build's freshness lives in the footer account's tooltip - not for a stranger.
    expect(screen.getByTestId("footer-account").getAttribute("title")).not.toMatch(/current/);
  });

  it("a build running from its checkout (source only) sees no release row", async () => {
    await renderWith({ release: false, source: true });
    expect(screen.queryByText("Release updates")).toBeNull();
    expect(screen.getByTestId("source-channel-note").textContent).toMatch(/Release installers are not offered here/);
    expect(screen.getByTestId("footer-account").getAttribute("title")).toMatch(/Build is current/);
  });

  it("an installed copy with a known checkout sees both", async () => {
    await renderWith({ release: true, source: true });
    expect(screen.getByText("Release updates")).toBeTruthy();
    expect(screen.getByTestId("source-channel-note").textContent).toMatch(/can also be rebuilt/);
  });

  it("the automatic check never asks the feed from a source-only build", async () => {
    vi.useFakeTimers();
    try {
      updateChannels.mockResolvedValue({ release: false, source: true });
      const stop = startAutoCheck();
      await act(() => vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAY_MS));
      expect(updateCheck).not.toHaveBeenCalled();
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the freshness hook returns nothing when there is no source channel", async () => {
    const { useBuildFreshness } = await vi.importActual<typeof import("@/lib/use-build-freshness")>(
      "@/lib/use-build-freshness",
    );
    useReleaseUpdateStore.setState({ channels: { release: true, source: false } });
    let seen: unknown = "unset";
    function Probe() {
      seen = useBuildFreshness();
      return null;
    }
    render(<Probe />);
    expect(seen).toBeNull();
  });
});
