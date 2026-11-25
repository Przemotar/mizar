// @vitest-environment jsdom
//
// s842 (owner ruling) — two things about the custom-system-prompt chip.
//
// 1. A FRESH INSTALL has no system-prompt file. The default used to be a path inside one monorepo
//    (`projects/claude-code-system-prompts/…`), which is a file nobody else has; turning the chip on
//    there spawned Claude Code against nothing. An operator who HAS chosen a file keeps it — the
//    choice lives in localStorage, not in the shipped constant — and that half is pinned here too,
//    because "no default" must not quietly become "your setting is gone".
// 2. The chip replaces Claude Code's OWN system prompt, which nothing in a two-word pill can say.
//    So the first click explains it, once, and the dismissal is permanent.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));

import { useUiPrefsStore } from "@/stores/uiPrefsStore";
import { LaunchOptionsToggle } from "../sidebar/LaunchOptionsToggle";
import {
  LAUNCH_OPTIONS_DEFAULTS,
  LAUNCH_OPTIONS_STORAGE_KEY,
  readFromStorage,
} from "@/lib/launch-options";
import { CSP_EXPLAINER_STORAGE_KEY, cspExplainerSeen } from "@/lib/csp-explainer";

const HIS_FILE = "/work/repo/prompts/custom-claudemd-only.md";

beforeEach(() => {
  localStorage.clear();
  useUiPrefsStore.setState({ launchOptionsOpen: true }); // B112: opened (folded is the default)
});
afterEach(cleanup);

function chip(): HTMLButtonElement {
  return screen.getByTestId("csp-chip") as HTMLButtonElement;
}

describe("the custom-system-prompt default (owner ruling, s842)", () => {
  it("a fresh install has NO file selected and ships no monorepo path", () => {
    expect(LAUNCH_OPTIONS_DEFAULTS.customSystemPromptPath).toBe("");
    expect(readFromStorage().customSystemPromptPath).toBe("");
    expect(readFromStorage().customSystemPrompt).toBe(false);
  });

  it("an operator's own stored file survives — the ruling removes a default, not a setting", () => {
    localStorage.setItem(
      LAUNCH_OPTIONS_STORAGE_KEY,
      JSON.stringify({ customSystemPrompt: true, customSystemPromptPath: HIS_FILE }),
    );
    const opts = readFromStorage();
    expect(opts.customSystemPromptPath).toBe(HIS_FILE);
    expect(opts.customSystemPrompt).toBe(true);
  });

  it("with no file the chip says so, and says what the click will do", () => {
    localStorage.setItem(CSP_EXPLAINER_STORAGE_KEY, "dismissed");
    render(<LaunchOptionsToggle />);
    expect(chip().getAttribute("title")).toMatch(/no file chosen/i);
  });

  it("with a stored file the chip names the file", () => {
    localStorage.setItem(CSP_EXPLAINER_STORAGE_KEY, "dismissed");
    localStorage.setItem(
      LAUNCH_OPTIONS_STORAGE_KEY,
      JSON.stringify({ customSystemPrompt: true, customSystemPromptPath: HIS_FILE }),
    );
    render(<LaunchOptionsToggle />);
    expect(chip().getAttribute("title")).toContain("custom-claudemd-only.md");
  });

  it("clicking the chip with no file does NOT turn it on against an empty path", () => {
    localStorage.setItem(CSP_EXPLAINER_STORAGE_KEY, "dismissed");
    render(<LaunchOptionsToggle />);
    fireEvent.click(chip());
    // the file dialog is what opens; the option stays off, so no spawn can carry an empty flag
    expect(readFromStorage().customSystemPrompt).toBe(false);
    expect(readFromStorage().customSystemPromptPath).toBe("");
  });
});

describe("the first-use explainer (owner ruling, s842)", () => {
  it("the first click shows it — and does not change the setting", () => {
    render(<LaunchOptionsToggle />);
    expect(screen.queryByTestId("csp-explainer")).toBeNull();

    fireEvent.click(chip());
    const note = screen.getByTestId("csp-explainer");
    const text = note.textContent ?? "";
    // what it must say: the mechanism, the risk, the docs, and the deliberate-use sentence
    expect(text).toMatch(/replaces Claude Code's built-in system prompt/i);
    expect(text).toMatch(/behaves differently/i);
    expect(text).toMatch(/--system-prompt-file/);
    expect(text).toMatch(/docs\.claude\.com/);
    expect(text).toMatch(/deliberately/i);
    // and it must be short enough to be read, not skipped
    expect(text.trim().split(/\s+/).length).toBeLessThanOrEqual(120);
    // the click explained, it did not act
    expect(readFromStorage().customSystemPrompt).toBe(false);
  });

  it("shows ONCE: dismissed, it never comes back — not in this window and not in the next one", () => {
    const first = render(<LaunchOptionsToggle />);
    fireEvent.click(chip());
    fireEvent.click(screen.getByText("Got it"));
    expect(screen.queryByTestId("csp-explainer")).toBeNull();
    expect(cspExplainerSeen()).toBe(true);

    // same window, another click: the chip does its job now
    fireEvent.click(chip());
    expect(screen.queryByTestId("csp-explainer")).toBeNull();

    // a fresh mount (the next launch) reads the same dismissal
    first.unmount();
    render(<LaunchOptionsToggle />);
    fireEvent.click(chip());
    expect(screen.queryByTestId("csp-explainer")).toBeNull();
  });

  it("after the dismissal the chip toggles a stored file as it always did", () => {
    localStorage.setItem(CSP_EXPLAINER_STORAGE_KEY, "dismissed");
    localStorage.setItem(
      LAUNCH_OPTIONS_STORAGE_KEY,
      JSON.stringify({ customSystemPrompt: false, customSystemPromptPath: HIS_FILE }),
    );
    render(<LaunchOptionsToggle />);
    fireEvent.click(chip());
    expect(readFromStorage().customSystemPrompt).toBe(true);
    expect(readFromStorage().customSystemPromptPath).toBe(HIS_FILE);
  });
});
