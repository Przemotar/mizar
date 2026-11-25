// @vitest-environment jsdom
//
// T1411 (s702) — the recovery toast on a live-session refusal.
//
// The backend refuses a spawn into a checkout that still has a live session (prefix `OCCUPIED:`).
// Two things here are load-bearing and would rot silently:
//   1. "Restart" must NOT be the offered action — it re-runs the identical spawn and gets refused
//      again, teaching the operator that the guard is broken rather than that the checkout is busy.
//   2. The override button's LABEL is a contract: the E2E smoke clicks it by text to keep the gate
//      from going red whenever a human happens to be working in the target checkout.
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { RecoveryToast } from "../pane/RecoveryToast";

const REFUSAL =
  "OCCUPIED: a live session is already working in C:/repo/wt-1 (session S690, last active 2min ago).";

// Without this, each render stacks another toast into the same document and every query matches
// twice — the failure reads like a duplicate-element bug in the component, which it is not.
afterEach(cleanup);

describe("RecoveryToast — T1411 occupancy refusal", () => {
  it("offers a knowing override instead of a Restart that would just be refused again", () => {
    render(
      <RecoveryToast
        status="error"
        errorMessage={REFUSAL}
        occupied
        onSpawnAnyway={vi.fn()}
        onRestart={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /Spawn anyway/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
  });

  it("shows WHO holds the checkout — the fact the override decision hangs on", () => {
    render(
      <RecoveryToast
        status="error"
        errorMessage={REFUSAL}
        occupied
        onSpawnAnyway={vi.fn()}
        onRestart={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByText(/session S690/)).toBeTruthy();
    expect(screen.getByText(/Refused/i)).toBeTruthy();
  });

  it("the override button actually fires the override (not the plain restart)", () => {
    const onSpawnAnyway = vi.fn();
    const onRestart = vi.fn();
    render(
      <RecoveryToast
        status="error"
        errorMessage={REFUSAL}
        occupied
        onSpawnAnyway={onSpawnAnyway}
        onRestart={onRestart}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Spawn anyway/i }));
    expect(onSpawnAnyway).toHaveBeenCalledTimes(1);
    expect(onRestart).not.toHaveBeenCalled();
  });

  it("an ordinary crash still gets Restart (the guard's UI must not swallow the normal path)", () => {
    render(
      <RecoveryToast
        status="error"
        errorMessage="spawn failed: claude not found"
        onRestart={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Restart" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Spawn anyway/i })).toBeNull();
  });
});
