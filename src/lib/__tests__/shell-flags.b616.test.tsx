// @vitest-environment jsdom
//
// E13 / B616: the shell's CSS reads flags on `.lc-shell` instead of 13 `:has()` rules. A flag stands
// while any element holding it is mounted; a pane in the top-right corner holds data-tr-pane, and
// data-tr-active while it is the active one; a version banner holds data-has-banner.

import { describe, it, expect, afterEach } from "vitest";
import { useRef } from "react";
import { render, cleanup } from "@testing-library/react";
import { paneCornerFlags, shellFlagRef, useShellFlags } from "@/lib/shell-flags";

afterEach(cleanup);

const shell = () => document.querySelector(".lc-shell")!;

function Pane({ corner, active }: { corner?: string; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useShellFlags(ref, ...paneCornerFlags(corner, active));
  return <div ref={ref} className="lc-pane" />;
}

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

  it("the top-right pane holds data-tr-pane, and data-tr-active while active; others hold none", () => {
    const { rerender } = render(<div className="lc-shell"><Pane corner="tl" active /><Pane corner="tr" active={false} /></div>);
    expect(shell().hasAttribute("data-tr-pane")).toBe(true);
    expect(shell().hasAttribute("data-tr-active")).toBe(false);
    rerender(<div className="lc-shell"><Pane corner="tl" active={false} /><Pane corner="tr" active /></div>);
    expect(shell().hasAttribute("data-tr-active")).toBe(true);
    rerender(<div className="lc-shell"><Pane corner="tl" active /></div>);
    expect(shell().hasAttribute("data-tr-pane")).toBe(false);
    expect(shell().hasAttribute("data-tr-active")).toBe(false);
  });

  it("a callback ref holds its flag while its element is mounted", () => {
    const { rerender } = render(<div className="lc-shell"><div ref={shellFlagRef("data-has-banner")} /></div>);
    expect(shell().hasAttribute("data-has-banner")).toBe(true);
    rerender(<div className="lc-shell" />);
    expect(shell().hasAttribute("data-has-banner")).toBe(false);
  });

  it("a corner named among others (tl tr) still counts as top-right", () => {
    expect(paneCornerFlags("tl tr", false)).toEqual(["data-tr-pane"]);
    expect(paneCornerFlags(undefined, true)).toEqual([]);
  });
});
