// @vitest-environment jsdom
//
// Guards the Opus 4.8 model-pick fix (T630): the picker must list 4.8, show it
// first (default), describe it as flagship, mark the current model, and pretty-name
// auto-discovered ids. Render-only — the select path (closeTab/openTab → tauri invoke)
// is not exercised here, so no tauri mock is needed.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, within, fireEvent } from "@testing-library/react";
import { ModelPicker, isCurrentModel } from "../pane-input/ModelPicker";
import { MODELS } from "@/lib/tauri";
import { useTabsStore } from "@/stores/tabsStore";

afterEach(cleanup);

function renderPicker(overrides: Partial<Parameters<typeof ModelPicker>[0]> = {}) {
  return render(
    <ModelPicker
      tabId="tab-1"
      agentId="alpha"
      label="alpha"
      currentModel="opus-4-8"
      // s790: the picker's REAL input is a live list — aliases from `claude --help`, the models this
      // machine has run, and (next) the ids compiled into the installed CLI binary. These tests used
      // to render with no list at all, so they exercised the FALLBACK and then asserted concrete
      // versions on it. That is what kept a rotten constant looking maintained: `sonnet-4-6` was
      // pinned by a test and had never run here, while `opus-5` — the most-used model — was absent.
      availableModels={["fable-5", "opus-5", "opus-4-8", "opus-4-7", "sonnet-5", "haiku-4-5"]}
      onClose={() => {}}
      {...overrides}
    />,
  );
}

describe("ModelPicker", () => {
  // T1842 (owner s849 14:19): the short list is the Claude Code default + the newest model of each
  // family; what the live source offers beyond that sits behind "All models…".
  it("the short list: Claude Code default, then the newest of each family; the rest behind All models…", () => {
    // on an Opus 5.5 pane (the pane's own model stays on the short list even when it is older)
    renderPicker({ currentModel: "opus-5-5" });
    expect(screen.getByText("Claude Code default")).toBeTruthy();
    // CC 2.1.284 added Sonnet 5.5 (the `sonnet` alias moved to it), so it is the newest Sonnet now.
    // B92: CC 2.1.293 made Haiku 5.5 the family's newest (alias `haiku`).
    // CC 2.1.321 added Fable 5.2 (the `fable` alias moved to it), so Fable 5.1 went behind All models.
    for (const newest of ["Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5"]) expect(screen.getByText(newest)).toBeTruthy();
    expect(screen.queryByText("Fable 5.1")).toBeNull();
    expect(screen.queryByText("Opus 4.8")).toBeNull();
    expect(screen.queryByText("Sonnet 5")).toBeNull();
    fireEvent.click(screen.getByTestId("model-picker-all"));
    // s382 / s813: everything the live source offers is still selectable, one click away.
    expect(screen.getByText("Opus 4.8")).toBeTruthy();
    expect(screen.getByText("Opus 5")).toBeTruthy();
    expect(screen.getByText("Sonnet 5")).toBeTruthy();
  });

  it("still offers an older model as a selectable fallback (behind All models…)", () => {
    renderPicker();
    fireEvent.click(screen.getByTestId("model-picker-all"));
    expect(screen.getByText("Opus 4.7")).toBeTruthy();
  });

  it("marks the current model with a (current) badge", () => {
    renderPicker({ currentModel: "opus-4-7" });
    const badge = screen.getByText("(current)");
    expect(badge).toBeTruthy();
    const row = badge.closest("div")?.parentElement;
    expect(row && within(row).queryByText("Opus 4.7")).toBeTruthy();
  });

  // T1803: Opus 5.5 is offered even when the live list lags, and on a 5.5 pane the badge sits on
  // the Opus 5.5 row, not on Opus 5.
  it("offers Opus 5.5 and marks it, not Opus 5, as current on a 5.5 pane", () => {
    renderPicker({ currentModel: "claude-opus-5-5" });
    const badge = screen.getByText("(current)");
    const row = badge.closest("div")?.parentElement;
    expect(row && within(row).queryByText("Opus 5.5")).toBeTruthy();
    expect(row && within(row).queryByText("Opus 5")).toBeNull();
  });

  it("pretty-names an id it has no metadata for", () => {
    // A future id must still render a human label, not the raw string.
    renderPicker({ availableModels: ["opus-9-9"], currentModel: "opus-9-9" });
    expect(screen.getByText("Opus 9.9")).toBeTruthy();
  });

  // s825-fix2 C1(a) — the cost hole. In the parity sweep, dismissing this overlay left the
  // session respawned and `lc-default-model` moved to "auto": every later spawn went out with no
  // `--model` line (log 14:40:39, 14:42:57) while the chip still advertised "haiku". A dismissal
  // must be free: no override write, no launch-default write, no restart.
  it("Escape cancels: no override write, no launch default write, no restart", () => {
    const onClose = vi.fn();
    const updateOverrides = vi.spyOn(useTabsStore.getState(), "updateOverrides");
    const closeTab = vi.spyOn(useTabsStore.getState(), "closeTab");
    const openTab = vi.spyOn(useTabsStore.getState(), "openTab");
    window.localStorage.setItem("lc-default-model", "haiku");
    renderPicker({ onClose });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(updateOverrides).not.toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
    expect(openTab).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("lc-default-model")).toBe("haiku");
    updateOverrides.mockRestore();
    closeTab.mockRestore();
    openTab.mockRestore();
  });

  it("clicking the backdrop cancels the same way", () => {
    const onClose = vi.fn();
    const updateOverrides = vi.spyOn(useTabsStore.getState(), "updateOverrides");
    const { container } = renderPicker({ onClose });
    fireEvent.click(container.firstChild as Element);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(updateOverrides).not.toHaveBeenCalled();
    updateOverrides.mockRestore();
  });

  it("falls back to ALIASES when no live list is available", () => {
    // The last-resort path: CLI missing / config unreadable. Aliases cannot go stale, because an
    // alias resolves to whatever the latest model is — so this assertion survives model releases,
    // which is exactly what the old versioned assertions did not.
    expect(MODELS[0]).toBe("auto");
    expect(MODELS).toContain("opus");
    expect(MODELS).toContain("sonnet");
    expect(MODELS.some((m) => /\d/.test(m))).toBe(false);
  });
});

// s825-fix2 C1(d): the overlay called `claude-fable-5-1[1m]` "current" on a pane running haiku,
// because the pane's real model arrives as CC's full statusline id and the rows carry short ids.
describe("isCurrentModel", () => {
  it("matches a short row id against the full id CC reports", () => {
    expect(isCurrentModel("haiku-4-5", "haiku-4-5-20251001")).toBe(true);
    expect(isCurrentModel("haiku", "haiku-4-5-20251001")).toBe(true);
    expect(isCurrentModel("opus-5", "claude-opus-5")).toBe(true);
  });

  it("does not mark a different family or a different version", () => {
    expect(isCurrentModel("fable-5", "haiku-4-5-20251001")).toBe(false);
    expect(isCurrentModel("opus-4-8", "opus-4-7")).toBe(false);
    expect(isCurrentModel("auto", "haiku-4-5")).toBe(false);
  });

  // T1803 - before the fix `opus-5` prefix-matched `claude-opus-5-5`, so an Opus 5.5 pane marked
  // Opus 5 "(current)" (and a Fable 5.1 pane marked Fable 5).
  it("keeps Opus 5.5 and Opus 5 apart in both directions", () => {
    expect(isCurrentModel("opus-5", "claude-opus-5-5")).toBe(false);
    expect(isCurrentModel("opus-5", "claude-opus-5-5[1m]")).toBe(false);
    expect(isCurrentModel("opus-5-5", "claude-opus-5")).toBe(false);
    expect(isCurrentModel("opus-5-5", "claude-opus-5-5")).toBe(true);
    expect(isCurrentModel("opus-5-5", "claude-opus-5-5[1m]")).toBe(true);
    expect(isCurrentModel("opus-5-5", "claude-opus-5-5-20260915")).toBe(true);
    expect(isCurrentModel("fable-5", "claude-fable-5-1[1m]")).toBe(false);
    // A bare alias still names its family's current member.
    expect(isCurrentModel("opus", "claude-opus-5-5")).toBe(true);
  });

  it("marks nothing when the pane's model is unknown", () => {
    expect(isCurrentModel("auto", null)).toBe(false);
    expect(isCurrentModel("opus-5", "")).toBe(false);
  });
});

describe("T1842 - the pane's own model stays on the short list", () => {
  it("an older model the pane runs is shown (and marked) without opening All models…", () => {
    renderPicker({ currentModel: "opus-4-8" });
    expect(screen.getByText("Opus 4.8")).toBeTruthy();
    expect(screen.getByText("(current)")).toBeTruthy();
    expect(screen.queryByText("Opus 4.7")).toBeNull();
  });
});
