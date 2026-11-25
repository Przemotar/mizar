// @vitest-environment jsdom
//
// T1812 (owner s848 23:43): "a „new empty project" button that asks for the project's name and
// creates a new folder for it". The dialog asks for a name, shows where the folder goes, creates it
// through `create_empty_project` and hands the new project on (the sidebar then opens a session);
// a refusal (existing name) is shown in the dialog and nothing is handed on.
// Owner s849 14:09-14:10: the root is `<home>/claude-projects` (resolved by Rust) unless a folder
// was picked in Settings or through "Change…"; that override travels with both calls.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const openDialog = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...a: unknown[]) => openDialog(...a) }));

import { NewEmptyProjectDialog } from "../modals/NewEmptyProjectDialog";

afterEach(cleanup);
beforeEach(() => {
  invoke.mockReset();
  openDialog.mockReset();
  localStorage.removeItem("claude-launcher:new-projects-root");
});

const HOME_ROOT = "C:\\Users\\someone\\claude-projects";

describe("T1812 New empty project", () => {
  it("asks for a name, shows the full target path, creates it and hands the project on", async () => {
    invoke.mockImplementation((cmd: string, args?: { name?: string; rootOverride?: string | null }) => {
      if (cmd === "empty_project_root") return Promise.resolve(args?.rootOverride ?? HOME_ROOT);
      if (cmd === "create_empty_project")
        return Promise.resolve({ id: "my-app", label: args!.name, working_dir: `${HOME_ROOT}\\${args!.name}` });
      return Promise.resolve(null);
    });
    const onCreated = vi.fn();
    const onClose = vi.fn();
    render(<NewEmptyProjectDialog onCreated={onCreated} onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "my-app" } });
    await waitFor(() => expect(screen.getByTestId("new-project-path").textContent).toBe(`${HOME_ROOT}\\my-app`));
    expect(invoke).toHaveBeenCalledWith("empty_project_root", { rootOverride: null });
    fireEvent.click(screen.getByRole("button", { name: "Create and open" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "my-app" })));
    expect(invoke).toHaveBeenCalledWith("create_empty_project", { name: "my-app", rootOverride: null });
    expect(onClose).toHaveBeenCalled();
  });

  it("Change… picks a folder, remembers it, and the path and the create call use it", async () => {
    invoke.mockImplementation((cmd: string, args?: { name?: string; rootOverride?: string | null }) => {
      if (cmd === "empty_project_root") return Promise.resolve(args?.rootOverride ?? HOME_ROOT);
      if (cmd === "create_empty_project") return Promise.resolve({ id: "x", label: "x", working_dir: "D:\\Work\\x" });
      return Promise.resolve(null);
    });
    openDialog.mockResolvedValue("D:\\Work");
    render(<NewEmptyProjectDialog onCreated={() => {}} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("new-project-change-root"));
    await waitFor(() => expect(screen.getByTestId("new-project-path").textContent).toBe("D:\\Work\\x"));
    expect(localStorage.getItem("claude-launcher:new-projects-root")).toBe("D:\\Work");
    fireEvent.click(screen.getByRole("button", { name: "Create and open" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("create_empty_project", { name: "x", rootOverride: "D:\\Work" }));
    expect(screen.queryByTestId("new-project-root-space-warning")).toBeNull();
  });

  it("a picked folder with a space shows the one-line warning", async () => {
    localStorage.setItem("claude-launcher:new-projects-root", "D:\\My Work");
    invoke.mockImplementation((cmd: string, args?: { rootOverride?: string | null }) =>
      Promise.resolve(cmd === "empty_project_root" ? args?.rootOverride : null),
    );
    render(<NewEmptyProjectDialog onCreated={() => {}} onClose={() => {}} />);
    expect((await screen.findByTestId("new-project-root-space-warning")).textContent).toMatch(/contains a space/);
  });

  it("an existing name is refused with the backend's message, and nothing is created", async () => {
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "empty_project_root") return Promise.resolve(HOME_ROOT);
      if (cmd === "create_empty_project")
        return Promise.reject(`A folder named "taken" already exists in ${HOME_ROOT}. Pick another name.`);
      return Promise.resolve(null);
    });
    const onCreated = vi.fn();
    render(<NewEmptyProjectDialog onCreated={onCreated} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "taken" } });
    fireEvent.click(screen.getByRole("button", { name: "Create and open" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain('A folder named "taken" already exists'));
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("an empty name cannot be submitted", () => {
    invoke.mockResolvedValue(HOME_ROOT);
    render(<NewEmptyProjectDialog onCreated={() => {}} onClose={() => {}} />);
    expect((screen.getByRole("button", { name: "Create and open" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
