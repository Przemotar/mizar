// @vitest-environment jsdom
//
// R04 (pre-release review 2026-09-29): a first start with Claude Code installed but never signed in
// was a silent dead end - the check passed on `claude --version`, the login view could not take
// input, and the launcher's own "no transcript after 30 s" warning was swallowed.

import { describe, it, expect, afterEach, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { AuthOnboardingModal, AUTH_RECHECK_MS, LOGIN_COMMAND, SIGN_IN_FINISH_MS } from "@/components/onboarding/AuthOnboardingModal";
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
  it("renders a notice that names the pane's Terminal, the first-run setup and the sign-in command (B847)", () => {
    const appendSystemMsg = vi.fn();
    const ctx = { tab: { tabId: "t", session: { session_id: "s" } }, sessionId: "s", appendSystemMsg } as unknown as StreamEventContext;
    handleSystemEvent(ctx, { type: "system", subtype: "not_ready_warning" } as never);
    expect(appendSystemMsg).toHaveBeenCalledTimes(1);
    const text = String(appendSystemMsg.mock.calls[0]![0]);
    expect(text).toContain("open Terminal from this pane's ⋯ menu");
    expect(text).toContain("first-run setup");
    expect(text).toContain("claude auth login");
  });
});

// B848: Sign in first - Mizar runs Claude Code's own sign-in (`account_sign_in`);
// the terminal command stays as the fallback, and the window asks again by itself.
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

describe("B848 - Sign in in the first-launch window", () => {
  it("Sign in runs Claude Code's sign-in and lets the user in when it succeeds", async () => {
    let finish: (v: unknown) => void = () => {};
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "auth_check") return Promise.resolve({ authenticated: false, error: "Claude Code is installed but not signed in." });
      if (cmd === "account_sign_in") return new Promise((r) => (finish = r));
      return Promise.resolve(true);
    });
    const done = vi.fn();
    render(<AuthOnboardingModal onAuthenticated={done} />);
    fireEvent.click(await screen.findByTestId("auth-sign-in"));
    expect(await screen.findByTestId("auth-signing")).toBeTruthy();
    expect(screen.getByTestId("auth-sign-in-cancel")).toBeTruthy();
    // the fallback stays on screen
    expect(screen.getByTestId("auth-login-command").textContent).toBe(LOGIN_COMMAND);
    invoke.mockImplementation((cmd: string) =>
      cmd === "auth_check" ? Promise.resolve({ authenticated: true }) : Promise.resolve(true),
    );
    finish({ plan: "max" });
    await waitFor(() => expect(done).toHaveBeenCalled());
  });

  it("a failed sign-in says why and offers Sign in again; Cancel says nothing red", async () => {
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "auth_check") return Promise.resolve({ authenticated: false });
      if (cmd === "account_sign_in") return Promise.reject("Claude Code's sign-in did not succeed (exit 1).");
      return Promise.resolve(true);
    });
    render(<AuthOnboardingModal onAuthenticated={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("auth-sign-in"));
    expect((await screen.findByTestId("auth-sign-in-error")).textContent).toMatch(/did not succeed/);
    expect(screen.getByTestId("auth-sign-in")).toBeTruthy();
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "auth_check") return Promise.resolve({ authenticated: false });
      if (cmd === "account_sign_in") return Promise.reject("Sign-in cancelled; the account is unchanged.");
      return Promise.resolve(true);
    });
    fireEvent.click(screen.getByTestId("auth-sign-in"));
    await waitFor(() => expect(screen.queryByTestId("auth-sign-in-error")).toBeNull());
  });

  it("asks Claude Code again every few seconds: a sign-in done in a terminal lets the user in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      invoke.mockResolvedValue({ authenticated: false });
      const done = vi.fn();
      render(<AuthOnboardingModal onAuthenticated={done} />);
      await screen.findByTestId("auth-sign-in");
      invoke.mockResolvedValue({ authenticated: true });
      await vi.advanceTimersByTimeAsync(AUTH_RECHECK_MS + 50);
      await waitFor(() => expect(done).toHaveBeenCalled());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("B848 review - Mizar's own sign-in does not outlive the window", () => {
  it("a sign-in seen by the background check cancels the one still waiting for the browser", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let signedIn = false;
      invoke.mockImplementation((cmd: string) => {
        if (cmd === "auth_check") return Promise.resolve({ authenticated: signedIn });
        if (cmd === "account_sign_in") return new Promise(() => {});
        return Promise.resolve(true);
      });
      const done = vi.fn();
      render(<AuthOnboardingModal onAuthenticated={done} />);
      fireEvent.click(await screen.findByTestId("auth-sign-in"));
      await screen.findByTestId("auth-signing");
      signedIn = true; // signed in with the terminal command meanwhile
      await vi.advanceTimersByTimeAsync(AUTH_RECHECK_MS + 50);
      await waitFor(() => expect(done).toHaveBeenCalled());
      // not at once: it may be Mizar's own login, still finishing
      expect(invoke).not.toHaveBeenCalledWith("account_sign_in_cancel");
      await vi.advanceTimersByTimeAsync(SIGN_IN_FINISH_MS + 50);
      await waitFor(() => expect(invoke).toHaveBeenCalledWith("account_sign_in_cancel"));
    } finally {
      vi.useRealTimers();
    }
  });
});
