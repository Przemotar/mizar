// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SlashCommandPopover, type SlashCommandItem } from "../pane-input/SlashCommandPopover";

// jsdom doesn't implement scrollIntoView — the auto-scroll effect calls it.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

const cmd = (name: string, kind: SlashCommandItem["kind"]): SlashCommandItem => ({
  name,
  description: `${name} desc`,
  kind,
});

describe("SlashCommandPopover", () => {
  it("shows an empty state when there are no commands", () => {
    render(
      <SlashCommandPopover commands={[]} selectedIndex={0} onSelect={() => {}} />,
    );
    expect(screen.getByText("No commands match")).toBeTruthy();
  });

  it("renders each command's /name and description", () => {
    const commands = [cmd("foo", "builtin"), cmd("bar", "user")];
    render(
      <SlashCommandPopover commands={commands} selectedIndex={0} onSelect={() => {}} />,
    );
    expect(screen.getByText("/foo")).toBeTruthy();
    expect(screen.getByText("/bar")).toBeTruthy();
    expect(screen.getByText("foo desc")).toBeTruthy();
  });

  it("shows ONE category divider per contiguous kind group", () => {
    // [builtin, builtin, user] → one "Built-in" (first builtin only) + one user header.
    const commands = [cmd("a", "builtin"), cmd("b", "builtin"), cmd("c", "user")];
    render(
      <SlashCommandPopover commands={commands} selectedIndex={0} onSelect={() => {}} />,
    );
    expect(screen.getAllByText("Built-in")).toHaveLength(1);
    expect(screen.getByText("User commands")).toBeTruthy();
  });

  it("calls onSelect with the clicked command", () => {
    const onSelect = vi.fn();
    const commands = [cmd("foo", "builtin"), cmd("bar", "user")];
    render(
      <SlashCommandPopover commands={commands} selectedIndex={0} onSelect={onSelect} />,
    );
    fireEvent.click(screen.getByText("/bar"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0].name).toBe("bar");
  });

  it("reports the hovered index via onHoverIndex", () => {
    const onHoverIndex = vi.fn();
    const commands = [cmd("foo", "builtin"), cmd("bar", "builtin")];
    render(
      <SlashCommandPopover
        commands={commands}
        selectedIndex={0}
        onSelect={() => {}}
        onHoverIndex={onHoverIndex}
      />,
    );
    fireEvent.mouseEnter(screen.getByText("/bar"));
    expect(onHoverIndex).toHaveBeenCalledWith(1);
  });
});
