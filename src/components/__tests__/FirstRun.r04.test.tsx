// @vitest-environment jsdom
//
// R04 (pre-release review 2026-09-29): a first start with Claude Code installed but never signed in
// was a silent dead end - the check passed on `claude --version`, the login view could not take
// input, and the launcher's own "no transcript after 30 s" warning was swallowed.

import { describe, it, expect, afterEach, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { AuthOnboardingModal, LOGIN_COMMAND } from "@/components/onboarding/AuthOnboardingModal";
import { handleSystemEvent } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";

beforeEach(() => invoke.mockReset());
afterEach(cleanup);

describe("R04 - the sign-in gate", () => {
  it("not signed in: the command to run, then a re-check that lets the user in", async () => {
    invoke.mockResolvedValueOnce({ authenticated: false, error: "Claude Code is installed but not signed in." });
    const done = vi.fn();
    render(<AuthOnboardingModal onAuthenticated={done} />);
    expect((await screen.findByTestId("auth-login-command")).textContent).toBe(LOGIN_COMMAND);
    expect(LOGIN_COMMAND).toBe("claude auth login");
    invoke.mockResolvedValueOnce({ authenticated: true });
    fireEvent.click(screen.getByTestId("auth-recheck"));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith("auth_check");
    expect(invoke).not.toHaveBeenCalledWith("auth_login_pty");
  });

  it("Continue anyway never locks anyone out", async () => {
    invoke.mockResolvedValueOnce({ authenticated: false });
    const done = vi.fn();
    render(<AuthOnboardingModal onAuthenticated={done} />);
    fireEvent.click(await screen.findByTestId("auth-continue"));
    expect(done).toHaveBeenCalled();
  });

  it("signed in: nothing on screen", async () => {
    invoke.mockResolvedValueOnce({ authenticated: true });
    const done = vi.fn();
    render(<AuthOnboardingModal onAuthenticated={done} />);
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(screen.queryByTestId("auth-gate")).toBeNull();
  });
});

describe("R04 - the 30 s not-ready warning is said in the pane", () => {
  it("renders a notice that names the Raw terminal and the sign-in command", () => {
    const appendSystemMsg = vi.fn();
    const ctx = { tab: { tabId: "t", session: { session_id: "s" } }, sessionId: "s", appendSystemMsg } as unknown as StreamEventContext;
    handleSystemEvent(ctx, { type: "system", subtype: "not_ready_warning" } as never);
    expect(appendSystemMsg).toHaveBeenCalledTimes(1);
    const text = String(appendSystemMsg.mock.calls[0]![0]);
    expect(text).toContain("Raw terminal");
    expect(text).toContain("claude auth login");
  });
});
