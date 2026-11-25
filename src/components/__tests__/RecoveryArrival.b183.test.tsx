// @vitest-environment jsdom
//
// B183 (21): a failure he watches - the recovery card glides into place like an asking card
// (`lc-enter-card`, 240 ms). A pane mounted on an ended session (restore, remount, back from the
// dock) shows the card still; Motion Off shows it still; no red light layer is added.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RecoveryToast, useRecoveryArrival } from "../pane/RecoveryToast";

/** PaneShell's shape: the arrival is asked above, the card mounts only while shown. */
function Pane({ status }: { status: "spawning" | "ready" | "ended" | "error" }) {
  const show = status === "error" || status === "ended";
  const enter = useRecoveryArrival(show);
  return show ? (
    <RecoveryToast status={status} onRestart={vi.fn()} onClose={vi.fn()} onDismiss={vi.fn()} enter={enter} />
  ) : (
    <div />
  );
}
const card = () => screen.getByTestId("refusal-banner");

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-motion");
});

describe("B183 (21) the recovery card on a live failure", () => {
  it("a pane mounted on an ended session shows the card still", () => {
    render(<Pane status="ended" />);
    expect(card().className).not.toContain("lc-enter-card");
  });

  it("ready -> error glides the card in", () => {
    const { rerender } = render(<Pane status="ready" />);
    rerender(<Pane status="error" />);
    expect(card().className).toContain("lc-enter-card");
  });

  it("error -> ended (the card already shown) does not replay", () => {
    const { rerender } = render(<Pane status="error" />);
    rerender(<Pane status="ended" />);
    expect(card().className).not.toContain("lc-enter-card");
  });

  it("Motion Off: no glide", () => {
    document.documentElement.setAttribute("data-motion", "off");
    const { rerender } = render(<Pane status="spawning" />);
    rerender(<Pane status="error" />);
    expect(card().className).not.toContain("lc-enter-card");
  });

  it("PaneShell wires it, and adds no red light layer", () => {
    const src = readFileSync(join(__dirname, "../pane/PaneShell.tsx"), "utf8");
    expect(src).toContain("const recoveryArrives = useRecoveryArrival(showRecoveryToast);");
    expect(src).toContain("enter={recoveryArrives}");
    const { rerender } = render(<Pane status="ready" />);
    rerender(<Pane status="error" />);
    expect(card().querySelectorAll("[class*='light']").length).toBe(0);
  });
});
