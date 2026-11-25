// @vitest-environment jsdom
//
// B180: the launcher ran from the evening, Claude Code updated itself overnight, and the version
// banner never came: the main window read the version once at startup. Coming back to the window
// now re-reads it, and the banner follows.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { refreshModelCatalog, watchModelCatalog } from "../model-catalog";
import { CcVersionBanner } from "@/components/app/CcVersionBanner";
import { installLiveModelCatalog, CC_MANIFEST_VERSION } from "@/generated/cc-capabilities";

const answer = (ccVersion: string) => ({ ccVersion, catalog: null, error: null });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

let stop: (() => void) | null = null;
beforeEach(() => {
  window.localStorage.clear();
  installLiveModelCatalog(null);
  invoke.mockReset();
});
afterEach(() => {
  stop?.();
  stop = null;
  cleanup();
});

describe("B180: the installed version is re-read when the window comes back", () => {
  it("shows the banner after an update that happened while the launcher ran", async () => {
    invoke.mockResolvedValue(answer(CC_MANIFEST_VERSION));
    await refreshModelCatalog();
    stop = watchModelCatalog(window);
    const { queryByTestId } = render(<CcVersionBanner />);
    expect(queryByTestId("cc-version-banner")).toBeNull();

    // Claude Code updated itself; nothing happens until the window is used again
    invoke.mockResolvedValue(answer("9.9.999"));
    expect(queryByTestId("cc-version-banner")).toBeNull();

    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(invoke).toHaveBeenLastCalledWith("live_model_catalog");
    expect(queryByTestId("cc-version-banner")?.textContent).toContain(
      `Tested with Claude Code ${CC_MANIFEST_VERSION}; you have 9.9.999`,
    );
  });

  it("re-reads when a hidden window becomes visible, not when it hides", async () => {
    invoke.mockResolvedValue(answer(CC_MANIFEST_VERSION));
    stop = watchModelCatalog(window);
    const vis = vi.spyOn(document, "visibilityState", "get");
    vis.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(invoke).not.toHaveBeenCalled();
    vis.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
    vis.mockRestore();
  });

  it("stops listening when unsubscribed", async () => {
    invoke.mockResolvedValue(answer(CC_MANIFEST_VERSION));
    watchModelCatalog(window)();
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(invoke).not.toHaveBeenCalled();
  });
});
