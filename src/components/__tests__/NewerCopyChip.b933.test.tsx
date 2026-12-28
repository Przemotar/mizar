// @vitest-environment jsdom
// B933 (D0100): the footer says a newer copy waits; the restart asks only where it would end a session.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
const ask = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/interrupt-guard", () => ({ askBeforeInterrupting: ask }));

import { NewerCopyChip, useNewerCopy } from "@/components/top-bar/NewerCopyChip";

const Probe = () => (useNewerCopy() ? <NewerCopyChip /> : null);
let answers: Record<string, unknown>;
beforeEach(() => {
  answers = { newer_copy_waits: true, pty_host_status: { detached: true } };
  invoke.mockReset().mockImplementation((cmd: string) => Promise.resolve(answers[cmd]));
  ask.mockReset().mockResolvedValue("cancel");
});
afterEach(cleanup);
const restarted = () => invoke.mock.calls.some(([c]) => c === "restart_launcher");

describe("B933 a newer copy waits", () => {
  it("nothing shows while there is none", async () => {
    answers.newer_copy_waits = false;
    render(<Probe />);
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(screen.queryByTestId("newer-copy-chip")).toBeNull();
  });

  it("restarts at once where the sessions live on", async () => {
    render(<Probe />);
    fireEvent.click(await screen.findByTestId("newer-copy-chip"));
    await waitFor(() => expect(restarted()).toBe(true));
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks where a restart would end them, and Cancel leaves Mizar running", async () => {
    answers.pty_host_status = { detached: false };
    render(<Probe />);
    fireEvent.click(await screen.findByTestId("newer-copy-chip"));
    await waitFor(() => expect(ask).toHaveBeenCalledWith("restart"));
    await new Promise((r) => setTimeout(r, 0));
    expect(restarted()).toBe(false);
  });
});
