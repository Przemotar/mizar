// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Pick } from "../ui/Pick";

afterEach(cleanup);

describe("Pick (one value from a list, as quiet text)", () => {
  it("says the value alone and names what is picked for a screen reader", () => {
    render(<Pick label="effort" title="Effort" value="xhigh" options={["auto", "xhigh"]} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "effort: xhigh" }).textContent).toBe("xhigh");
  });
  it("labelled: says both, with the readable value", () => {
    render(<Pick labelled label="Project" title="Project" value="all" valueLabel="All projects" options={["all", "a"]} onChange={vi.fn()} />);
    expect(screen.getByRole("button").textContent).toBe("Project:All projects");
  });
});
