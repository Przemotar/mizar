// @vitest-environment jsdom
//
// Covers HeaderDropdown's trigger render — the shared Radix dropdown primitive used by
// the view/permission/effort/model controls. Asserts the trigger surfaces label +
// valueLabel (with a fallback to the raw value). The portal menu's open behaviour is
// Radix-internal and finicky under jsdom, so this focuses on the always-visible trigger.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { HeaderDropdown } from "../ui/HeaderDropdown";

afterEach(cleanup);

describe("HeaderDropdown (shared dropdown trigger — T630 coverage)", () => {
  it("shows the label and the human-readable value label", () => {
    render(
      <HeaderDropdown
        label="view"
        title="View mode"
        value="normal"
        valueLabel="Normal"
        options={["normal", "verbose"]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("view:")).toBeTruthy();
    expect(screen.getByText("Normal")).toBeTruthy();
  });

  it("falls back to the raw value when no valueLabel is given", () => {
    render(
      <HeaderDropdown label="eff" title="Effort" value="xhigh" options={["auto", "xhigh"]} onChange={vi.fn()} />,
    );
    expect(screen.getByText("xhigh")).toBeTruthy();
  });
});
