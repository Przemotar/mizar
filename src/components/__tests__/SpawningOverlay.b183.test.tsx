// @vitest-environment jsdom
//
// B183 (22): the starting overlay hands over. A step that finishes while the overlay shows pops its
// check (240 ms); an overlay mounted part-way (a remount) pops nothing. When the session is up the
// overlay fades out over 120 ms and blocks nothing while it fades; Motion Off: gone at once.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SpawningOverlay } from "../pane/SpawningOverlay";
import { usePresence } from "@/lib/use-presence";
import { MOTION_FAST_MS } from "@/lib/motion";
import { appCss } from "@/__tests__/helpers/app-css";

const css = appCss();
const block = css.slice(css.indexOf("B183 batch 3b"));
const pops = () => document.querySelectorAll(".lc-spawn-pop");

/** PaneShell's shape: presence above, the overlay told when it is leaving and how it ended. */
function Pane({ status, phase }: { status: "spawning" | "ready" | "error"; phase?: "worktree" | "session" }) {
  const p = usePresence(status === "spawning", MOTION_FAST_MS);
  return p.present ? (
    <SpawningOverlay phase={phase} startedAt={1_000} now={4_000} leaving={p.leaving ? (status === "ready" ? "ready" : "failed") : undefined} />
  ) : null;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.documentElement.removeAttribute("data-motion");
});

describe("B183 (22) a finished step's check pops", () => {
  it("worktree -> session pops the worktree step's check, once", () => {
    const { rerender } = render(<SpawningOverlay phase="worktree" startedAt={1_000} now={2_000} />);
    expect(pops().length).toBe(0);
    rerender(<SpawningOverlay phase="session" startedAt={1_000} now={2_000} />);
    expect(pops().length).toBe(1);
    expect(screen.getAllByTestId("spawn-step-done")[0]!.className).toBe("lc-spawn-pop");
    expect(block).toMatch(/\.lc-spawn-pop \{[^}]*animation: lc-check-pop var\(--motion-glide\)/);
  });

  it("an overlay mounted on the session step (a remount) pops nothing", () => {
    render(<SpawningOverlay phase="session" startedAt={1_000} now={2_000} />);
    expect(screen.getAllByTestId("spawn-step-done").length).toBe(1);
    expect(pops().length).toBe(0);
  });

  it("Motion Off: no pop", () => {
    document.documentElement.setAttribute("data-motion", "off");
    const { rerender } = render(<SpawningOverlay phase="worktree" startedAt={1_000} now={2_000} />);
    rerender(<SpawningOverlay phase="session" startedAt={1_000} now={2_000} />);
    expect(pops().length).toBe(0);
  });
});

describe("B183 (22) the overlay fades out without holding input back", () => {
  it("spawning -> ready: every step done, fading, blocks nothing, then gone", () => {
    vi.useFakeTimers();
    const { rerender } = render(<Pane status="spawning" phase="session" />);
    const live = screen.getByTestId("spawning-overlay");
    expect(live.getAttribute("aria-busy")).toBe("true");
    rerender(<Pane status="ready" phase={undefined} />);
    const leaving = screen.getByTestId("spawning-overlay");
    expect(leaving.dataset.leaving).toBe("ready");
    expect(leaving.className).toBe("lc-spawn-leaving");
    expect(leaving.style.pointerEvents).toBe("none");
    expect(leaving.getAttribute("aria-busy")).toBeNull();
    // the words it showed stay while it fades; both steps are done
    expect(screen.getAllByTestId("spawn-step-done").length).toBe(2);
    expect(leaving.textContent).toContain("Starting the session");
    expect(block).toMatch(/\.lc-spawn-leaving \{ animation: lc-fade-out var\(--motion-fast\)/);
    act(() => vi.advanceTimersByTime(MOTION_FAST_MS + 10));
    expect(screen.queryByTestId("spawning-overlay")).toBeNull();
  });

  it("a failed spawn fades as it stood (no invented checks)", () => {
    const { rerender } = render(<Pane status="spawning" phase="session" />);
    rerender(<Pane status="error" phase={undefined} />);
    expect(screen.getByTestId("spawning-overlay").dataset.leaving).toBe("failed");
    expect(screen.getAllByTestId("spawn-step-done").length).toBe(1);
  });

  it("Motion Off: gone in the frame the session is up", () => {
    document.documentElement.setAttribute("data-motion", "off");
    const { rerender } = render(<Pane status="spawning" phase="session" />);
    rerender(<Pane status="ready" phase={undefined} />);
    expect(screen.queryByTestId("spawning-overlay")).toBeNull();
  });

  it("PaneShell keeps the overlay present for its exit", () => {
    const src = readFileSync(join(__dirname, "../pane/PaneShell.tsx"), "utf8");
    expect(src).toContain("const spawnOverlay = usePresence(spawnBlocking, MOTION_FAST_MS);");
    expect(src).toContain("{spawnOverlay.present && (");
  });
});
