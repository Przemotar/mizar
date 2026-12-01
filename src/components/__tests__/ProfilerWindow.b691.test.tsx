// @vitest-environment jsdom
// B691 (D0042 / D0043): the profiler window's shell - it opens on Overview, the tabs switch the
// view by click and by the arrow keys, the flag count shows only when something is marked.
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ProfilerWindow } from "@/components/profiler/ProfilerWindow";

afterEach(cleanup);

describe("B691: the profiler window", () => {
  it("opens on Overview, the health board", () => {
    render(<ProfilerWindow />);
    expect(screen.getByTestId("profiler-tab-overview").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("profiler-panel-overview")).toBeTruthy();
  });

  it("switches views by click and by the arrow keys", () => {
    render(<ProfilerWindow />);
    fireEvent.click(screen.getByTestId("profiler-tab-processes"));
    expect(screen.getByTestId("profiler-panel-processes")).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId("profiler-tab-processes"), { key: "ArrowRight" });
    expect(screen.getByTestId("profiler-panel-overview")).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId("profiler-tab-overview"), { key: "ArrowLeft" });
    expect(screen.getByTestId("profiler-panel-processes")).toBeTruthy();
  });

  it("shows the flag count only when something is marked", () => {
    const { rerender } = render(<ProfilerWindow />);
    expect(screen.queryByTestId("profiler-flag-count")).toBeNull();
    rerender(<ProfilerWindow flagCount={2} />);
    expect(screen.getByTestId("profiler-flag-count").textContent).toContain("2");
  });
});
