// @vitest-environment jsdom
//
// B206 (owner 2026-10-15, pick A; sign-in only): the initials open the account popover with one
// action, Sign in to another account, which runs Claude Code's own `claude auth login` through the
// `account_sign_in` command. Near a usage limit a Switch chip opens the same popover.
//
// FAILS BEFORE: the initials were a plain span with a tooltip, and no command signed anyone in.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
const refresh = vi.fn();
vi.mock("@/lib/use-usage-quota", () => ({ refreshUsageNow: () => refresh() }));

import { AccountMenu, SWITCH_NOTE, type Account } from "@/components/top-bar/AccountMenu";

const alpha: Account = { display_name: "Alpha Owner", email: "alpha@example.com", plan: "Max 20×", initials: "AO" };
const beta: Account = { display_name: "Beta Owner", email: "beta@example.com", plan: "Pro", initials: "BO" };

beforeEach(() => {
  invoke.mockReset();
  refresh.mockReset();
});
afterEach(cleanup);

const mount = () => {
  const onAccount = vi.fn();
  render(<AccountMenu account={alpha} onAccount={onAccount} title="t" ariaLabel="a" />);
  return onAccount;
};

describe("B265 no near-limit chip", () => {
  it("draws only the initials beside the account, whatever the usage", () => {
    mount();
    expect(screen.queryByTestId("account-switch-chip")).toBeNull();
    expect(screen.getByTestId("footer-account")).toBeTruthy();
  });
});

describe("B206 the account popover", () => {
  it("says who is signed in, and offers sign-in only (no sign-out)", () => {
    mount();
    fireEvent.click(screen.getByTestId("footer-account"));
    const pop = screen.getByTestId("account-popover");
    expect(pop.textContent).toContain("Alpha Owner");
    expect(pop.textContent).toContain("alpha@example.com");
    expect(pop.textContent).toContain("Max 20×");
    expect(pop.textContent).toContain(SWITCH_NOTE);
    expect(pop.textContent).not.toMatch(/sign out|log out/i);
  });

  it("signs in through the command, takes the new account and refreshes the meters", async () => {
    invoke.mockResolvedValueOnce(beta);
    const onAccount = mount();
    fireEvent.click(screen.getByTestId("footer-account"));
    fireEvent.click(screen.getByTestId("account-sign-in"));
    expect(invoke).toHaveBeenCalledWith("account_sign_in");
    await waitFor(() => expect(onAccount).toHaveBeenCalledWith(beta));
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByTestId("account-popover")).toBeNull();
  });

  it("while the browser step runs it can be cancelled, and a failure is said in the popover", async () => {
    let reject: (e: unknown) => void = () => {};
    invoke.mockImplementation((cmd: string) =>
      cmd === "account_sign_in" ? new Promise((_, r) => (reject = r)) : Promise.resolve(true),
    );
    const onAccount = mount();
    fireEvent.click(screen.getByTestId("footer-account"));
    fireEvent.click(screen.getByTestId("account-sign-in"));
    expect(screen.getByTestId("account-signing").textContent).toContain("Finish signing in in your browser");
    fireEvent.click(screen.getByTestId("account-sign-in-cancel"));
    expect(invoke).toHaveBeenCalledWith("account_sign_in_cancel");
    reject("Sign-in cancelled; the account is unchanged.");
    await waitFor(() => expect(screen.getByTestId("account-sign-in-error").textContent).toContain("unchanged"));
    expect(onAccount).not.toHaveBeenCalled();
    expect(screen.getByTestId("account-sign-in")).toBeTruthy();
  });
});
