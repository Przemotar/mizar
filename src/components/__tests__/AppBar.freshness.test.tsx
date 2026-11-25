// @vitest-environment jsdom
//
// T1742 (s830) — what the app bar renders for each build-freshness answer.
//
// The defect this pins is the `unknown` one. `build_freshness` has always had three answers, but
// the bar rendered a chip for two of them: `fresh` got a ✓, `stale` got the update pill, and
// `unknown` — a build made in an unmerged worktree, a garbage hash, git not answering — rendered
// NOTHING. Next to a ✓ that means "you are current", silence reads as "no news is good news",
// which is the one thing the check did not say (s830 unknown ≠ fresh gate).

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";

const freshnessAnswer = { current: null as unknown };
const pendingAnswer = { current: null as unknown };

// s839 — the build stamp is pinned here, not inherited from the checkout.
//
// `__GIT_HASH__` is a vite TEXT SUBSTITUTION: in a plain copy that is not a git repo it bakes to a
// sentinel, the freshness read then has no hash to measure against, and every case below used to go
// red for a reason that has nothing to do with the app (6 failures on a tarball copy, gate item 2).
// Mocking the stamp module is what makes this suite say something about the component instead of
// about how its checkout was made.
const stampAnswer = {
  current: { version: "0.1.0", date: "2026-09-15 12:00", hash: "abc1234", branch: "master" } as {
    version: string | null;
    date: string | null;
    hash: string | null;
    branch: string | null;
  },
};

vi.mock("@/lib/build-stamp", () => ({
  NO_GIT: "nogit",
  buildStamp: () => stampAnswer.current,
}));

vi.mock("@tauri-apps/api/core", () => ({
  // Per-command, never a blanket answer (the s804 scar).
  invoke: vi.fn((cmd: string) => {
    if (cmd === "build_freshness") return Promise.resolve(freshnessAnswer.current);
    if (cmd === "pending_update") return Promise.resolve(pendingAnswer.current);
    if (cmd === "confirm_launch_ok") return Promise.resolve(true);
    return Promise.resolve(null);
  }),
  Channel: class {
    onmessage?: (ev: unknown) => void;
  },
}));

import { AppBar } from "../top-bar/AppBar";
import { useCcStatusStore } from "@/stores/ccStatusStore";

const NOOP = () => {};

function bar() {
  return render(<AppBar onOpenSearch={NOOP} onOpenSettings={NOOP} />);
}


/**
 * The unknown-freshness chip itself, addressed by the explanation it carries.
 *
 * s839: the absence cases used to be written as `buildStrip()).not.toContain("?")`, which read the
 * chip THROUGH the build stamp — and the stamp contains a `?` of its own whenever vite could not
 * ask git (a copy that is not a git repo). Six tests went red on a fresh clone for a reason that
 * had nothing to do with freshness. Asking for the element makes the assertion say what it means
 * and makes it independent of how the build was stamped.
 */
function unknownChip(): HTMLElement | null {
  return screen.queryByTitle(/does NOT mean 'current'/);
}

afterEach(cleanup);
beforeEach(() => {
  // The invoke mock is module-level, so its call log outlives a test; a case that asserts a command
  // was NOT issued would otherwise read the previous case's calls.
  vi.clearAllMocks();
  useCcStatusStore.getState().clearAll();
  freshnessAnswer.current = null;
  pendingAnswer.current = null;
  stampAnswer.current = { version: "0.1.0", date: "2026-09-15 12:00", hash: "abc1234", branch: "master" };
});

// T1856 row 9: the version was in every manifest and on no screen.
describe("AppBar app version", () => {
  // B131 P4 (owner 2026-10-12): the build stamp is maintainer information - the version shows,
  // the build lives in its tooltip.
  // B155 (A4): the footer is one row - the version moved into the account avatar's tooltip.
  it("shows the app version and the build stamp in the account's tooltip, not as text", () => {
    bar();
    const title = screen.getByTestId("footer-account").getAttribute("title") ?? "";
    expect(title).toMatch(/Version 0\.1\.0/);
    expect(title).toMatch(/\nBuild /);
    expect(screen.queryByText("v0.1.0")).toBeNull();
    expect(screen.queryByText(/^build /)).toBeNull();
  });

  it("says 'dev' when the build carries no version", () => {
    stampAnswer.current = { version: null, date: null, hash: null, branch: null };
    bar();
    expect(screen.getByTestId("footer-account").getAttribute("title")).toMatch(/Version dev/);
  });
});

describe("AppBar build-freshness chip — one case per answer", () => {
  it("UNKNOWN: says so in words, never a tick and never silence", async () => {
    freshnessAnswer.current = { status: "unknown", commits_behind: 0, recent: [] };
    bar();
    // The chip is explainable in place, so it is not just a shrug — and it is the CHIP that must
    // carry it, not the build stamp next to it. B236 (F19): words, not a lone `?`.
    const chip = await waitFor(() => screen.getByTitle(/does NOT mean 'current'/));
    expect(chip.textContent).toBe("Build unknown");
    expect(screen.queryByTestId("update-chip")).toBeNull();
  });

  it("FRESH: said in the account's tooltip, and no Update button", async () => {
    freshnessAnswer.current = { status: "fresh", commits_behind: 0, recent: [] };
    bar();
    await waitFor(() => expect(screen.getByTestId("footer-account").getAttribute("title")).toMatch(/Build is current/));
    expect(screen.queryByTestId("update-chip")).toBeNull();
    expect(unknownChip()).toBeNull();
  });

  it("STALE: Update is the button (the count in its tooltip), and it opens the rebuild panel", async () => {
    freshnessAnswer.current = {
      status: "stale",
      commits_behind: 3,
      recent: ["abc1234 launcher: a change"],
    };
    bar();
    const chip = await waitFor(() => screen.getByTestId("update-chip"));
    // B155 (A4): one neutral "Update" chip in the footer row; the count is in its tooltip.
    expect(chip.textContent).toBe("Update");
    expect(chip.className).toBe("lc-sb-update");
    expect(chip.getAttribute("title")).toMatch(/3 commit\(s\) behind/);
    // Closed by default: an app bar must not carry a build panel nobody asked for.
    expect(screen.queryByRole("dialog", { name: "Rebuild launcher" })).toBeNull();
    fireEvent.click(chip);
    const panel = screen.getByRole("dialog", { name: "Rebuild launcher" });
    expect(panel.textContent).toContain("3 commits behind");
    expect(screen.getByRole("button", { name: "Rebuild & update" })).toBeTruthy();
    // Clicking again closes it — the chip is a toggle, not a one-way trip.
    fireEvent.click(chip);
    expect(screen.queryByRole("dialog", { name: "Rebuild launcher" })).toBeNull();
  });

  it("a pending-update marker at start means the PREVIOUS build never booted → offer a rollback", async () => {
    freshnessAnswer.current = { status: "fresh", commits_behind: 0, recent: [] };
    pendingAnswer.current = {
      slot: "/Applications/Mizar.app",
      backup: "/Applications/Mizar.app.old",
      artifact: "/repo/…/Mizar.app",
      git_ref: "master@abc1234",
      at_epoch: 1_757_000_000,
    };
    bar();
    const pill = await waitFor(() => screen.getByText("rollback?"));
    // It names the version that failed and where the good copy still is — a rollback offer without
    // that is a button the operator cannot reason about.
    expect(pill.getAttribute("title")).toContain("master@abc1234");
    expect(pill.getAttribute("title")).toContain("Mizar.app.old");
  });

  it("no marker (the normal start) means no rollback pill", async () => {
    freshnessAnswer.current = { status: "fresh", commits_behind: 0, recent: [] };
    bar();
    await waitFor(() => expect(screen.getByTestId("footer-account").getAttribute("title")).toMatch(/Build is current/));
    expect(screen.queryByText("rollback?")).toBeNull();
  });

  // s839 — a build with no git identity (a tarball copy, git absent) must still answer. It used to
  // return before the invoke, leaving the bar silent next to a ✓ that means "current".
  it("NO GIT IDENTITY: the chip says unknown, and the backend is never asked", async () => {
    stampAnswer.current = { version: "0.1.0", date: "2026-09-15 12:00", hash: null, branch: null };
    const { invoke } = await import("@tauri-apps/api/core");
    bar();
    const chip = await waitFor(() => screen.getByTitle(/does NOT mean 'current'/));
    expect(chip.textContent).toBe("Build unknown");
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "build_freshness")).toBe(false);
  });

  // s835 — the rebuild begins with `git pull --ff-only`; when that pull cannot run, pressing
  // "update" stops before building. The operator learns it here, not from a build log.
  it("a blocked fast-forward is shown as its own chip, with the reason, at any status", async () => {
    freshnessAnswer.current = {
      status: "stale",
      commits_behind: 3,
      recent: ["abc1234 launcher: something"],
      measured_ref: "origin/master",
      behind_origin: 90,
      ff_blocked: "local master is 90 commit(s) behind origin and the checkout has uncommitted changes",
    };
    bar();
    const chip = await waitFor(() => screen.getByTestId("freshness-pull-blocked"));
    expect(chip.getAttribute("title")).toContain("90");
    expect(chip.getAttribute("title")).toContain("uncommitted");
  });

  it("nothing blocking the pull renders no chip — the warning is not decorative", async () => {
    freshnessAnswer.current = {
      status: "fresh",
      commits_behind: 0,
      recent: [],
      measured_ref: "origin/master",
      behind_origin: 0,
      ff_blocked: null,
    };
    bar();
    await waitFor(() => expect(screen.getByTestId("footer-account").getAttribute("title")).toMatch(/Build is current/));
    expect(screen.queryByTestId("freshness-pull-blocked")).toBeNull();
  });
});
