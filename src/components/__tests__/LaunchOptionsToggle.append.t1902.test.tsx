// @vitest-environment jsdom
//
// T1902 (owner s853) — the system-prompt file can be APPENDED to Claude Code's own prompt instead of
// replacing it. A saved config without a mode stays Replace; the chip label shows the mode; the
// mode toggle lives in the file popover; the spawn carries exactly one of the two flags.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));

import { LaunchOptionsToggle } from "../sidebar/LaunchOptionsToggle";
import { useUiPrefsStore } from "@/stores/uiPrefsStore";
import {
  LAUNCH_OPTIONS_DEFAULTS,
  LAUNCH_OPTIONS_STORAGE_KEY,
  readFromStorage,
} from "@/lib/launch-options";
import { CSP_EXPLAINER_STORAGE_KEY } from "@/lib/csp-explainer";

const FILE = "/repo/library/design-session/design-session.md";

beforeEach(() => {
  // B112: these pin the "short" chips (his B20 / T1877 picks); "words" is the default now.
  useUiPrefsStore.setState({ launchOptionsOpen: true }); // B112: the launch options opened (folded is the default)
  localStorage.clear();
});
afterEach(cleanup);

function store(v: object) {
  localStorage.setItem(LAUNCH_OPTIONS_STORAGE_KEY, JSON.stringify(v));
}

function openMenu() {
  fireEvent.pointerDown(
    screen.getByLabelText("System prompt menu"),
    new PointerEvent("pointerdown", { bubbles: true, ctrlKey: false, button: 0 }),
  );
}

describe("T1902 - the stored mode", () => {
  it("defaults to replace, and a config saved before the mode existed stays replace", () => {
    expect(LAUNCH_OPTIONS_DEFAULTS.customSystemPromptMode).toBe("replace");
    store({ customSystemPrompt: true, customSystemPromptPath: FILE });
    expect(readFromStorage().customSystemPromptMode).toBe("replace");
  });

  it("keeps append, and reads an unknown value as replace", () => {
    store({ customSystemPromptMode: "append" });
    expect(readFromStorage().customSystemPromptMode).toBe("append");
    store({ customSystemPromptMode: "both" });
    expect(readFromStorage().customSystemPromptMode).toBe("replace");
  });
});

describe("T1902 - the chip and the popover toggle", () => {
  beforeEach(() => {
    localStorage.setItem(CSP_EXPLAINER_STORAGE_KEY, "dismissed");
  });

  it("the chip label shows the mode (B236 F29: System prompt: default / replace / append)", () => {
    store({ customSystemPrompt: true, customSystemPromptPath: FILE, customSystemPromptMode: "append" });
    render(<LaunchOptionsToggle />);
    const chip = screen.getByTestId("csp-chip");
    expect(chip.textContent).toBe("System prompt: append");
    expect(chip.getAttribute("title")).toMatch(/append/i);
  });

  it("the popover switches replace -> append -> replace and keeps the file", () => {
    store({ customSystemPrompt: true, customSystemPromptPath: FILE });
    render(<LaunchOptionsToggle />);
    expect(screen.getByTestId("csp-chip").textContent).toBe("System prompt: replace");
    openMenu();
    expect(screen.getByTestId("csp-mode-replace").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByTestId("csp-mode-append"));
    expect(readFromStorage().customSystemPromptMode).toBe("append");
    expect(readFromStorage().customSystemPromptPath).toBe(FILE);
    expect(screen.getByTestId("csp-chip").textContent).toBe("System prompt: append");
    expect(screen.getByTestId("csp-mode-append").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByTestId("csp-mode-replace"));
    expect(readFromStorage().customSystemPromptMode).toBe("replace");
    expect(screen.getByTestId("csp-chip").textContent).toBe("System prompt: replace");
  });
});

describe("B20 - the menu's three modes: default / replace / append", () => {
  beforeEach(() => {
    localStorage.setItem(CSP_EXPLAINER_STORAGE_KEY, "dismissed");
  });

  it("Default turns the file off and keeps it; Append turns it back on in that mode", () => {
    store({ customSystemPrompt: true, customSystemPromptPath: FILE, customSystemPromptMode: "replace" });
    render(<LaunchOptionsToggle />);
    openMenu();
    expect(screen.getByTestId("csp-mode-default").getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByTestId("csp-mode-default"));
    expect(readFromStorage().customSystemPrompt).toBe(false);
    expect(readFromStorage().customSystemPromptPath).toBe(FILE);
    expect(screen.getByTestId("csp-chip").textContent).toBe("System prompt: default");
    expect(screen.getByTestId("csp-mode-default").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("csp-mode-replace").getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByTestId("csp-mode-append"));
    expect(readFromStorage().customSystemPrompt).toBe(true);
    expect(readFromStorage().customSystemPromptMode).toBe("append");
    expect(screen.getByTestId("csp-chip").textContent).toBe("System prompt: append");
  });

  it("Replace with no file chosen asks for one instead of turning on an empty path", async () => {
    const dialog = await import("@tauri-apps/plugin-dialog");
    render(<LaunchOptionsToggle />);
    openMenu();
    fireEvent.click(screen.getByTestId("csp-mode-replace"));
    expect(dialog.open).toHaveBeenCalled();
    expect(readFromStorage().customSystemPrompt).toBe(false);
  });
});

describe("T1902 - the first-use explainer follows the mode", () => {
  it("in append mode it says the file is added to Claude Code's prompt, with the append flag", () => {
    store({ customSystemPromptPath: FILE, customSystemPromptMode: "append" });
    render(<LaunchOptionsToggle />);
    fireEvent.click(screen.getByTestId("csp-chip"));
    const text = screen.getByTestId("csp-explainer").textContent ?? "";
    expect(text).toMatch(/adds .* to Claude Code's (own|built-in) system prompt/i);
    expect(text).toMatch(/--append-system-prompt-file/);
    expect(text).not.toMatch(/replaces Claude Code's built-in system prompt/i);
    expect(text.trim().split(/\s+/).length).toBeLessThanOrEqual(120);
  });
});
