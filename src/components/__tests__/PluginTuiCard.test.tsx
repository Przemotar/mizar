// @vitest-environment jsdom
//
// T1778 (owner s847 08:59: custom UI in the launcher, never "open the raw terminal") — the card
// for Claude Code's `/plugin` TUI. What the owner loses when this is wrong is concrete: his F26
// screenshot is a pane that says the launcher has no UI for the command while the whole menu sits
// in a terminal he cannot see.
//
// The cases below are the contract: the tabs are a MAP (text, not controls), a row click is
// driven BY INDEX relative to the TUI's own caret, and there is always a way out that is Claude
// Code's own key.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { PluginTuiCard } from "../prompts/PluginTuiCard";
import type { PluginTuiScreen } from "@/lib/pty-plugin-tui";

const SCREEN: PluginTuiScreen = {
  tabs: [
    { title: "Discover", current: true },
    { title: "Installed", current: false },
    { title: "Marketplaces", current: false },
    { title: "Errors", current: false },
    { title: "Stats", current: false },
  ],
  heading: "Discover plugins (1/312)",
  rows: [
    { index: 1, label: "frontend-design · claude-plugins-official", desc: "Create…", selected: true },
    { index: 2, label: "superpowers · claude-plugins-official", selected: false },
    { index: 3, label: "code-review · claude-plugins-official", selected: false },
  ],
  scopeMenu: false,
};

const SCOPE: PluginTuiScreen = {
  tabs: [],
  heading: "Install unity@unity-agent-plugin",
  rows: [
    { index: 1, label: "Install for you (user)", selected: true },
    { index: 2, label: "Install for all collaborators (project)", selected: false },
    { index: 3, label: "Install for this repo only (local)", selected: false },
    { index: 4, label: "Open homepage", selected: false },
    { index: 5, label: "Back", selected: false },
  ],
  scopeMenu: true,
};

afterEach(cleanup);

describe("the /plugin card", () => {
  it("draws the TUI's tabs, heading and rows — and marks the tab the TUI is on", () => {
    render(<PluginTuiCard screen={SCREEN} onSelect={() => {}} onBack={() => {}} />);
    const tabs = screen.getByTestId("plugin-tui-tabs");
    expect(tabs.textContent).toBe("DiscoverInstalledMarketplacesErrorsStats");
    expect(
      Array.from(tabs.children)
        .filter((c) => c.getAttribute("data-current") === "1")
        .map((c) => c.textContent),
    ).toEqual(["Discover"]);
    expect(screen.getByText("Discover plugins (1/312)")).toBeTruthy();
    expect(screen.getAllByTestId("plugin-tui-row")).toHaveLength(3);
  });

  it("a row click is reported by POSITION, so the caller can aim from the TUI's caret", () => {
    const onSelect = vi.fn();
    render(<PluginTuiCard screen={SCREEN} onSelect={onSelect} onBack={() => {}} />);
    fireEvent.click(screen.getAllByTestId("plugin-tui-row")[2]!);
    expect(onSelect).toHaveBeenCalledWith(2);
  });

  it("the card's own focus moves with ↑↓ and Enter picks it — never the parsed caret alone", () => {
    const onSelect = vi.fn();
    render(<PluginTuiCard screen={SCREEN} onSelect={onSelect} onBack={() => {}} />);
    const card = screen.getByTestId("plugin-tui-card");
    fireEvent.keyDown(card, { key: "ArrowDown" });
    fireEvent.keyDown(card, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it("THE OWNER'S WAY OUT: a Back control and Esc, both Claude Code's own key", () => {
    const onBack = vi.fn();
    render(<PluginTuiCard screen={SCREEN} onSelect={() => {}} onBack={onBack} />);
    fireEvent.click(screen.getByTestId("plugin-tui-back"));
    expect(onBack).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByTestId("plugin-tui-card"), { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  it("never tells the operator to open the raw terminal — that is the ruling this card exists for", () => {
    render(<PluginTuiCard screen={SCREEN} onSelect={() => {}} onBack={() => {}} />);
    expect(screen.getByTestId("plugin-tui-card").textContent).not.toMatch(/raw terminal|terminalu/i);
  });

  it("the install-scope menu names the question and offers every scope Claude Code offers", () => {
    render(<PluginTuiCard screen={SCOPE} onSelect={() => {}} onBack={() => {}} />);
    expect(screen.getByTestId("plugin-tui-card").textContent).toContain(
      "Where should this plugin be installed?",
    );
    expect(screen.getAllByTestId("plugin-tui-row").map((r) => r.textContent)).toEqual([
      "1Install for you (user)",
      "2Install for all collaborators (project)",
      "3Install for this repo only (local)",
      "4Open homepage",
      "5Back",
    ]);
  });
});
