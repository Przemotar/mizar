// @vitest-environment jsdom
//
// E13 / B616: the shell's CSS reads flags on `.lc-shell` instead of `:has()` rules. A flag stands
// while any element holding it is mounted; a version banner holds data-has-banner.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { shellFlagRef } from "@/lib/shell-flags";

afterEach(cleanup);

const shell = () => document.querySelector(".lc-shell")!;

describe("E13 B616: shell flags", () => {
  it("a flag stands while any holder is mounted", () => {
    const flag = shellFlagRef("data-has-banner");
    const { rerender } = render(<div className="lc-shell"><span ref={flag} /><span ref={flag} /></div>);
    expect(shell().hasAttribute("data-has-banner")).toBe(true);
    rerender(<div className="lc-shell"><span ref={flag} /></div>);
    expect(shell().hasAttribute("data-has-banner")).toBe(true);
    rerender(<div className="lc-shell" />);
    expect(shell().hasAttribute("data-has-banner")).toBe(false);
  });

  it("a callback ref holds its flag while its element is mounted", () => {
    const { rerender } = render(<div className="lc-shell"><div ref={shellFlagRef("data-has-banner")} /></div>);
    expect(shell().hasAttribute("data-has-banner")).toBe(true);
    rerender(<div className="lc-shell" />);
    expect(shell().hasAttribute("data-has-banner")).toBe(false);
  });
});
