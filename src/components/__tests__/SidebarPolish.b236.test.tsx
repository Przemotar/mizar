// @vitest-environment jsdom
//
// B236 batch 4 (docs/redesign/b236/BUILD.md): F19 - a failed freshness check is a chip in words with
// the reason and Retry behind it (it was a lone "?"); F24 - inside the artifacts panel the file's
// close is a worded button, not a second ×; F28 - the failed clone's git output breaks only after a
// "/". Each fails on the code before its fix.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFilePreview: () => Promise.resolve({ contents: "x", path: "/mock/alpha/a.ts", root: "agent root" }),
  readFileBase64: vi.fn(),
  writeFile: vi.fn(),
  openInDefaultApp: vi.fn(),
}));

import { FreshnessFailedChip, freshnessUnknownLabel } from "../top-bar/FreshnessFailedChip";
import { FileDrawer } from "../files/FileDrawer";
import { breakAtSlashes } from "../sidebar/CloneRows";

afterEach(cleanup);

describe("B236 F19: a failed freshness check says so", () => {
  const failed = { status: "unknown" as const, commits_behind: 0, recent: [], error: "launcher source dir is not inside a checkout." };

  it("the chip is words, the popover holds the reason and Retry", () => {
    const onRetry = vi.fn();
    render(<FreshnessFailedChip freshness={failed} onRetry={onRetry} />);
    const chip = screen.getByTestId("build-unknown");
    expect(chip.tagName).toBe("BUTTON");
    expect(chip.textContent).toBe("Check failed");
    expect(chip.getAttribute("title")).toContain("not inside a checkout. It is asked again in 30 s");
    fireEvent.click(chip);
    expect(screen.getByTestId("freshness-reason").textContent).toMatch(/^Launcher source dir is not inside a checkout\. It is asked again/);
    fireEvent.click(screen.getByTestId("freshness-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("freshness-popover")).toBeNull();
  });

  it("an unknown with nothing to measure is named apart from a failed check", () => {
    expect(freshnessUnknownLabel({})).toBe("Build unknown");
    expect(freshnessUnknownLabel({ error: "x" })).toBe("Check failed");
  });
});

describe("B236 F24: one × in the Files tab's corner", () => {
  it("with a close label the file's close is a worded button", () => {
    render(<FileDrawer agentId="alpha" subPath="a.ts" onClose={() => {}} closeLabel="Close file" />);
    const b = screen.getByTestId("file-drawer-close");
    expect(b.textContent).toBe("Close file");
    expect(b.querySelector("svg")).toBeNull();
  });
  it("on its own (the window's right pane) it keeps the ×, its only close", () => {
    render(<FileDrawer agentId="alpha" subPath="a.ts" onClose={() => {}} />);
    expect(screen.getByLabelText("Close the file").querySelector("svg")).not.toBeNull();
  });
});

describe("B236 F28: the git output breaks after a slash, never inside a word", () => {
  it("keeps each segment whole and offers a break after every '/'", () => {
    const msg = "fatal: unable to access 'https://github.com/acme/alpha-cli.git/': Could not resolve host";
    const { container } = render(<span>{breakAtSlashes(msg)}</span>);
    expect(container.textContent).toBe(msg);
    const whole = [...container.querySelectorAll(".lc-nobr")].map((s) => s.textContent);
    expect(whole).toContain("alpha-cli.git/");
    expect(container.querySelectorAll("wbr").length).toBe(5);
  });
});
