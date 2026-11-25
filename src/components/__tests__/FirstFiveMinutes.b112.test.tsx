// @vitest-environment jsdom
//
// B112 (owner 2026-10-09: "the first 5 minutes - do all you described"; "do as you recommend"):
// a launcher with no project and the sidebar's launch options. Owner 2026-10-12 picked "Steps" and
// "Folded" of three variants each; only those remain. B264: the diagnostic tools switch is gone.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EmptyState } from "@/components/app/EmptyState";
import { LaunchOptionsToggle } from "@/components/sidebar/LaunchOptionsToggle";
import { useAgentsStore } from "@/stores/agentsStore";
import { useUiPrefsStore } from "@/stores/uiPrefsStore";

beforeEach(() => {
  localStorage.clear();
  useAgentsStore.setState({ agents: [] } as never);
  useUiPrefsStore.setState({ launchOptionsOpen: false });
});
afterEach(cleanup);

describe("B112 first-run page", () => {
  it("steps (the default): the page says the three steps, the add buttons in the first, no dialog over it", () => {
    render(<EmptyState agentsExt={[]} />);
    expect(screen.getByTestId("first-run-steps")).toBeTruthy();
    expect(screen.getByText("Start with a folder")).toBeTruthy();
    expect(screen.getByTestId("empty-add-project")).toBeTruthy();
    expect(screen.queryByText("Welcome to the launcher")).toBeNull();
  });
});

describe("B112 launch options", () => {
  it("folded (the only layout) is one summary line that opens to the chips and folds back", () => {
    render(<LaunchOptionsToggle />);
    expect(screen.getByTestId("launch-chips-folded").textContent).toMatch(/New sessions: default settings/);
    expect(screen.queryByTestId("dsp-chip")).toBeNull();
    fireEvent.click(screen.getByTestId("launch-chips-folded"));
    expect(screen.getByTestId("dsp-chip")).toBeTruthy();
    fireEvent.click(screen.getByTestId("launch-chips-fold"));
    expect(screen.queryByTestId("dsp-chip")).toBeNull();
  });
});
