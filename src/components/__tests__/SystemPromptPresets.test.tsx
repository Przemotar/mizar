// @vitest-environment jsdom
//
// Owner request 2026-10-01: the system prompt chip's presets are the *.md files under
// prompts/system-prompts/** in the launcher's checkout (plus the prompts saved from the chip); a
// fresh install without that folder still works, with an empty list; and a prompt can be written
// and saved from the chip, after which it is in the list and selected.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));

type File = { path: string; name: string; folder: string; source: "checkout" | "saved" };
const h = vi.hoisted(() => ({
  files: [] as { path: string; name: string; folder: string; source: "checkout" | "saved" }[],
  saved: [] as { name: string; content: string; path: string | null }[],
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "list_system_prompts") return h.files;
    if (cmd === "read_system_prompt") return "You are a careful reviewer.";
    if (cmd === "save_system_prompt") {
      const path = (args.path as string | null) ?? `/launcher/prompts/system-prompts/custom/${String(args.name)}.md`;
      h.saved.push({ name: String(args.name), content: String(args.content), path: (args.path as string | null) ?? null });
      if (!h.files.some((f) => f.path === path)) h.files.push({ path, name: `${String(args.name)}.md`, folder: "custom", source: "checkout" });
      return path;
    }
    return null;
  }),
}));

import { LaunchOptionsToggle } from "../sidebar/LaunchOptionsToggle";
import { SystemPromptEditorHost } from "../modals/SystemPromptEditor";
import { LAUNCH_OPTIONS_STORAGE_KEY, readFromStorage } from "@/lib/launch-options";
import { CSP_EXPLAINER_STORAGE_KEY } from "@/lib/csp-explainer";
import { __resetCspPresetsForTests } from "@/lib/system-prompt-presets";
import { forgetPromptFile } from "@/lib/system-prompt-history";
import { useUiPrefsStore } from "@/stores/uiPrefsStore";

const REPO: File[] = [
  { path: "/launcher/prompts/system-prompts/v2.1.280/custom-agent-base.md", name: "custom-agent-base.md", folder: "v2.1.280", source: "checkout" },
  { path: "/launcher/prompts/system-prompts/v2.1.138/custom-minimal.md", name: "custom-minimal.md", folder: "v2.1.138", source: "checkout" },
];

beforeEach(() => {
  // B112: the "short" chips (his B20 pick); "words" is the default now.
  useUiPrefsStore.setState({ launchOptionsOpen: true }); // B112: the launch options opened (folded is the default)
  localStorage.clear();
  localStorage.setItem(CSP_EXPLAINER_STORAGE_KEY, "dismissed");
  forgetPromptFile(""); // the history keeps a module-level copy; this rewrites it from the cleared storage
  __resetCspPresetsForTests();
  h.files = [];
  h.saved = [];
});
afterEach(cleanup);

function openMenu() {
  fireEvent.pointerDown(
    screen.getByLabelText("System prompt menu"),
    new PointerEvent("pointerdown", { bubbles: true, ctrlKey: false, button: 0 }),
  );
}

describe("system prompt presets from prompts/system-prompts/**", () => {
  it("THE CASE: the menu lists the folder's prompt files, and a click selects one", async () => {
    h.files = [...REPO];
    render(<LaunchOptionsToggle />);
    openMenu();
    await waitFor(() => expect(screen.getAllByTestId("csp-preset-row")).toHaveLength(2));
    const rows = screen.getAllByTestId("csp-preset-row");
    expect(rows[0]!.textContent).toContain("custom-agent-base.md");
    expect(rows[0]!.textContent).toContain("v2.1.280");
    fireEvent.click(rows[1]!);
    const opts = readFromStorage();
    expect(opts.customSystemPrompt).toBe(true);
    expect(opts.customSystemPromptPath).toBe(REPO[1]!.path);
    expect(screen.getByTestId("csp-chip").textContent).toBe("System prompt: replace");
  });

  it("a fresh install without the folder: an empty list, the menu still works", async () => {
    render(<LaunchOptionsToggle />);
    openMenu();
    await waitFor(() => expect(screen.getByTestId("csp-no-presets")).toBeTruthy());
    expect(screen.queryAllByTestId("csp-preset-row")).toHaveLength(0);
    expect(screen.getByTestId("csp-new-prompt")).toBeTruthy();
    expect(screen.getByTestId("csp-mode-default")).toBeTruthy();
  });

  it("a prompt written in the chip is saved, appears in the list and is selected", async () => {
    h.files = [...REPO];
    localStorage.setItem(LAUNCH_OPTIONS_STORAGE_KEY, JSON.stringify({ customSystemPromptMode: "append" }));
    render(
      <>
        <LaunchOptionsToggle />
        <SystemPromptEditorHost />
      </>,
    );
    openMenu();
    fireEvent.click(await screen.findByTestId("csp-new-prompt"));
    fireEvent.change(await screen.findByTestId("system-prompt-name"), { target: { value: "reviewer-strict" } });
    fireEvent.change(screen.getByTestId("system-prompt-text"), { target: { value: "Review every diff line by line." } });
    fireEvent.click(screen.getByTestId("system-prompt-save"));
    await waitFor(() => expect(screen.queryByTestId("system-prompt-editor")).toBeNull());
    expect(h.saved).toEqual([{ name: "reviewer-strict", content: "Review every diff line by line.", path: null }]);
    const opts = readFromStorage();
    expect(opts.customSystemPromptPath).toBe("/launcher/prompts/system-prompts/custom/reviewer-strict.md");
    expect(opts.customSystemPrompt).toBe(true);
    expect(opts.customSystemPromptMode).toBe("append");
    openMenu();
    await waitFor(() => expect(screen.getAllByTestId("csp-preset-row").some((r) => r.textContent?.includes("reviewer-strict.md"))).toBe(true));
  });

  it("the pencil edits a listed prompt in place", async () => {
    h.files = [...REPO];
    render(
      <>
        <LaunchOptionsToggle />
        <SystemPromptEditorHost />
      </>,
    );
    openMenu();
    const edit = (await screen.findAllByTestId("csp-preset-edit"))[0]!;
    fireEvent.click(edit);
    await waitFor(() => expect((screen.getByTestId("system-prompt-text") as HTMLTextAreaElement).value).toBe("You are a careful reviewer."));
    expect(screen.queryByTestId("system-prompt-name")).toBeNull();
    fireEvent.change(screen.getByTestId("system-prompt-text"), { target: { value: "You are a strict reviewer." } });
    fireEvent.click(screen.getByTestId("system-prompt-save"));
    await waitFor(() => expect(h.saved).toHaveLength(1));
    expect(h.saved[0]).toMatchObject({ content: "You are a strict reviewer.", path: REPO[0]!.path });
    // an edit does not change which prompt is selected
    expect(readFromStorage().customSystemPrompt).toBe(false);
  });
});
