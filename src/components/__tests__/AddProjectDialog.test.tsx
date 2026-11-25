// @vitest-environment jsdom
//
// B144 (owner 2026-10-13, variant B): the Add project dialog - one field for a folder, a GitHub URL
// or owner/name; the account's repositories and the folders on this machine below it, matched by
// git origin; the button says what will happen. Mocks the IPC layer and the native folder picker.
// (Replaces the T223 picker-first dialog's tests; its Esc and focus checks are kept below.)

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act, within } from "@testing-library/react";

const m = vi.hoisted(() => ({
  open: vi.fn(),
  detect: vi.fn(),
  add: vi.fn(),
  ghState: vi.fn(),
  ghRepos: vi.fn(),
  localClones: vi.fn(),
  clonePlan: vi.fn(),
  cloneRepo: vi.fn(),
  cloneCancel: vi.fn(),
  ghLogin: vi.fn(),
  ghLoginCancel: vi.fn(),
  ghQueriesStop: vi.fn(),
  openUrl: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...a: unknown[]) => m.open(...a) }));
vi.mock("@/lib/tauri", () => ({
  detectProjectMarkers: (...a: unknown[]) => m.detect(...a),
  addProject: (...a: unknown[]) => m.add(...a),
  ghState: (...a: unknown[]) => m.ghState(...a),
  ghRepos: (...a: unknown[]) => m.ghRepos(...a),
  localClones: (...a: unknown[]) => m.localClones(...a),
  clonePlan: (...a: unknown[]) => m.clonePlan(...a),
  cloneRepo: (...a: unknown[]) => m.cloneRepo(...a),
  cloneCancel: (...a: unknown[]) => m.cloneCancel(...a),
  ghLogin: (...a: unknown[]) => m.ghLogin(...a),
  ghLoginCancel: (...a: unknown[]) => m.ghLoginCancel(...a),
  ghQueriesStop: (...a: unknown[]) => m.ghQueriesStop(...a),
  openUrl: (...a: unknown[]) => m.openUrl(...a),
}));

import { AddProjectDialog } from "../modals/AddProjectDialog";
import { useClonesStore } from "@/stores/clonesStore";

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const REPOS = [
  { nameWithOwner: "acme/alpha-cli", description: "Command-line tools for alpha", isPrivate: true, pushedAt: hoursAgo(2), url: null },
  { nameWithOwner: "acme/beta-web", description: "The beta website", isPrivate: false, pushedAt: hoursAgo(26), url: null },
  { nameWithOwner: "gamma-labs/gamma-sync", description: "Sync service", isPrivate: true, pushedAt: hoursAgo(72), url: null },
  { nameWithOwner: "acme/delta-docs", description: "Documentation", isPrivate: false, pushedAt: hoursAgo(24 * 8), url: null },
];
const LOCAL = {
  clone_root: "/mock/u/Projects",
  home: "/mock/u",
  projects: [{ id: "beta", label: "beta", dir: "/mock/u/Projects/beta", origin: "acme/beta-web" }],
  folders: [
    { path: "/mock/u/Projects/gamma-sync", name: "gamma-sync", origin: "gamma-labs/gamma-sync" },
    { path: "/mock/u/Projects/theta", name: "theta", origin: null },
  ],
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderDialog() {
  const onClose = vi.fn();
  const onAdded = vi.fn();
  const onOpenProject = vi.fn();
  render(<AddProjectDialog onClose={onClose} onAdded={onAdded} onOpenProject={onOpenProject} />);
  return { onClose, onAdded, onOpenProject };
}

const field = () => screen.getByTestId("addp-field") as HTMLInputElement;
const primary = () => screen.getByTestId("addp-primary") as HTMLButtonElement;
const type = (v: string) => fireEvent.change(field(), { target: { value: v } });

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  useClonesStore.setState({ jobs: [], landing: [] });
  m.ghState.mockResolvedValue({ state: "signed_in", login: "mock-user" });
  m.ghRepos.mockResolvedValue(REPOS);
  m.localClones.mockResolvedValue(LOCAL);
  m.clonePlan.mockImplementation(async (repo: string) => ({
    path: `/mock/u/Projects/${repo.split("/")[1]}`,
    already_cloned: false,
  }));
  m.cloneCancel.mockResolvedValue(true);
  m.ghLoginCancel.mockResolvedValue(true);
  m.openUrl.mockResolvedValue(undefined);
  m.ghQueriesStop.mockResolvedValue(0);
  m.add.mockImplementation(async ({ path, label }: { path: string; label?: string }) => ({
    id: label ?? path.split("/").pop(),
    label: label ?? path.split("/").pop(),
    working_dir: path,
  }));
  m.detect.mockResolvedValue({ exists: true, is_dir: true, folder_name: "x" });
});
afterEach(cleanup);

async function listLoaded() {
  await waitFor(() => expect(screen.getAllByTestId("addp-repo-row").length).toBe(4));
}

describe("AddProjectDialog (B144)", () => {
  it("opens without the folder picker, titled Add project, focus in the field", async () => {
    renderDialog();
    await listLoaded();
    expect(m.open).not.toHaveBeenCalled();
    const panel = screen.getByRole("dialog");
    expect(panel.getAttribute("aria-label")).toBe("Add project");
    expect(panel.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(field());
    expect(field().placeholder).toBe("Folder, GitHub URL or owner/name");
    expect(screen.getByTestId("addp-gh-head").textContent).toContain("On GitHub · mock-user");
  });

  it("lists unmatched repositories by push, matched ones last with Open / Add, and the folders not yet added", async () => {
    renderDialog();
    await listLoaded();
    const rows = screen.getAllByTestId("addp-repo-row");
    expect(rows.map((r) => r.querySelector(".lc-addp-name")?.textContent)).toEqual([
      "acme/alpha-cli",
      "acme/delta-docs",
      "acme/beta-web",
      "gamma-labs/gamma-sync",
    ]);
    expect(rows[0].textContent).toContain("pushed 2h ago");
    expect(rows[2].textContent).toContain("already a project: beta");
    expect(within(rows[2]).getByTestId("addp-row-open")).toBeTruthy();
    expect(rows[3].textContent).toContain("cloned in ~/Projects/gamma-sync, not on the list");
    expect(within(rows[3]).getByTestId("addp-row-add")).toBeTruthy();
    const folders = screen.getAllByTestId("addp-folder-row");
    expect(folders.map((f) => f.textContent)).toEqual(["~/Projects/thetanot added yet"]);
    // nothing selected yet: Add, disabled
    expect(primary().textContent).toBe("Add");
    expect(primary().disabled).toBe(true);
  });

  it("the button says what will happen for each kind of input", async () => {
    renderDialog();
    await listLoaded();
    type("/srv/work/alpha");
    expect(primary().textContent).toBe("Add");
    expect(primary().disabled).toBe(false);
    type("~/Projects/omega");
    expect(primary().textContent).toBe("Add");
    type("https://github.com/acme/omega.git");
    expect(primary().textContent).toBe("Clone and add");
    type("acme/omega");
    expect(primary().textContent).toBe("Clone and add");
    type("alpha");
    expect(primary().textContent).toBe("Clone and add");
    expect(screen.getAllByTestId("addp-repo-row")[0].getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(screen.getByTestId("addp-clone-hint").textContent).toContain("Clones into ~/Projects/alpha-cli"));
    type("acme/beta-web");
    expect(primary().textContent).toBe("Open");
    type("theta");
    expect(primary().textContent).toBe("Add");
    type("nothing-matches-this");
    expect(primary().disabled).toBe(true);
  });

  it("↑ ↓ move the selection and Enter runs it", async () => {
    const { onOpenProject, onClose } = renderDialog();
    await listLoaded();
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(screen.getAllByTestId("addp-repo-row")[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(screen.getAllByTestId("addp-repo-row")[2].getAttribute("aria-selected")).toBe("true");
    expect(primary().textContent).toBe("Open");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onOpenProject).toHaveBeenCalledWith("beta", "beta");
    expect(onClose).toHaveBeenCalled();
  });

  it("a click on a row keeps the keyboard working (focus stays in the field, keys on the panel too)", async () => {
    renderDialog();
    await listLoaded();
    const rows = screen.getAllByTestId("addp-repo-row");
    const down = fireEvent.mouseDown(rows[1]);
    expect(down).toBe(false); // default prevented: the field keeps focus
    fireEvent.click(rows[1]);
    expect(document.activeElement).toBe(field());
    expect(rows[1].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowDown" });
    expect(screen.getAllByTestId("addp-repo-row")[2].getAttribute("aria-selected")).toBe("true");
  });

  it("a double click adds once and clones once (s545 guard)", async () => {
    let resolveAdd!: (v: unknown) => void;
    m.add.mockReturnValue(new Promise((r) => (resolveAdd = r)));
    renderDialog();
    await listLoaded();
    type("/srv/work/alpha");
    fireEvent.click(primary());
    fireEvent.click(primary());
    await waitFor(() => expect(m.add).toHaveBeenCalledTimes(1));
    await act(async () => resolveAdd({ id: "alpha", label: "alpha", working_dir: "/srv/work/alpha" }));
    cleanup();
    m.cloneRepo.mockReturnValue(new Promise(() => {}));
    renderDialog();
    await listLoaded();
    type("acme/omega");
    const btn = primary();
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(m.cloneRepo).toHaveBeenCalledTimes(1);
  });

  it("Open on a matched project row opens it; Add on a matched folder adds it without cloning", async () => {
    const first = renderDialog();
    await listLoaded();
    fireEvent.click(screen.getByTestId("addp-row-open"));
    expect(first.onOpenProject).toHaveBeenCalledWith("beta", "beta");
    expect(first.onClose).toHaveBeenCalledTimes(1);
    // the dialog closes after Open; a fresh one for the Add
    cleanup();
    const { onAdded } = renderDialog();
    await listLoaded();
    fireEvent.click(screen.getByTestId("addp-row-add"));
    await waitFor(() => expect(m.add).toHaveBeenCalledWith({ path: "/mock/u/Projects/gamma-sync", label: undefined }));
    expect(onAdded).toHaveBeenCalledWith(expect.objectContaining({ working_dir: "/mock/u/Projects/gamma-sync" }), "folder");
    expect(m.cloneRepo).not.toHaveBeenCalled();
  });

  it("a folder path is checked, then added", async () => {
    const { onAdded, onClose } = renderDialog();
    await listLoaded();
    type("/srv/work/alpha");
    fireEvent.click(primary());
    await waitFor(() => expect(m.add).toHaveBeenCalledWith({ path: "/srv/work/alpha", label: undefined }));
    expect(m.detect).toHaveBeenCalledWith("/srv/work/alpha");
    expect(onAdded).toHaveBeenCalledWith(expect.objectContaining({ working_dir: "/srv/work/alpha" }), "folder");
    expect(onClose).toHaveBeenCalled();
  });

  it("a path that is not a folder says so and adds nothing", async () => {
    m.detect.mockResolvedValue({ exists: false, is_dir: false, folder_name: "nope" });
    renderDialog();
    await listLoaded();
    type("/srv/nope");
    fireEvent.click(primary());
    await waitFor(() => expect(screen.getByTestId("addp-error").textContent).toBe("There is no folder at /srv/nope."));
    expect(m.add).not.toHaveBeenCalled();
  });

  it("Choose folder… puts the picked path into the field", async () => {
    m.open.mockResolvedValue("/srv/work/picked");
    renderDialog();
    await listLoaded();
    fireEvent.click(screen.getByTestId("addp-choose-folder"));
    await waitFor(() => expect(field().value).toBe("/srv/work/picked"));
    expect(primary().textContent).toBe("Add");
  });

  // B179 (owner 2026-10-14): the clone lives in the sidebar (CloneRows.b179.test.tsx covers its
  // progress, status, failure and finish); the dialog hands it over and closes at once.
  it("Clone and add hands the clone to the sidebar and closes at once", async () => {
    m.cloneRepo.mockReturnValue(new Promise(() => {}));
    const { onAdded, onClose } = renderDialog();
    await listLoaded();
    type("alpha");
    fireEvent.click(primary());
    expect(m.cloneRepo).toHaveBeenCalledWith(expect.stringMatching(/^clone-/), "acme/alpha-cli", null, null, expect.any(Function));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAdded).not.toHaveBeenCalled();
    const jobs = useClonesStore.getState().jobs;
    expect(jobs.map((j) => [j.slug, j.name, j.state])).toEqual([["acme/alpha-cli", "alpha-cli", "running"]]);
  });

  it("a double click starts one clone", async () => {
    m.cloneRepo.mockReturnValue(new Promise(() => {}));
    renderDialog();
    await listLoaded();
    type("alpha");
    fireEvent.click(primary());
    fireEvent.click(primary());
    expect(m.cloneRepo).toHaveBeenCalledTimes(1);
  });

  it("a repository already cloned at the destination is added, not cloned", async () => {
    m.clonePlan.mockResolvedValue({ path: "/mock/u/Projects/omega", already_cloned: true });
    const { onAdded } = renderDialog();
    await listLoaded();
    type("acme/omega");
    await waitFor(() => expect(primary().textContent).toBe("Add"));
    fireEvent.click(primary());
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(m.add).toHaveBeenCalledWith({ path: "/mock/u/Projects/omega", label: undefined });
    expect(m.cloneRepo).not.toHaveBeenCalled();
  });

  it("signed out: one sign-in row; signing in shows the code, then the list loads", async () => {
    m.ghState.mockResolvedValue({ state: "signed_out" });
    const login = deferred<unknown>();
    let emit: (ev: unknown) => void = () => {};
    m.ghLogin.mockImplementation((on: (ev: unknown) => void) => {
      emit = on;
      return login.promise;
    });
    renderDialog();
    await waitFor(() => expect(screen.getByTestId("addp-gh-signin")).toBeTruthy());
    expect(screen.getByTestId("addp-gh-signin").textContent).toContain("Sign in to see your repositories, private ones included");
    expect(screen.getByTestId("addp-gh-head").textContent).toContain("not signed in");
    // pasting a public URL still clones
    type("https://github.com/acme/omega");
    expect(primary().textContent).toBe("Clone and add");
    type("");
    fireEvent.click(screen.getByTestId("addp-signin"));
    expect(m.ghLogin).toHaveBeenCalled();
    expect(screen.getByTestId("addp-gh-head").textContent).toContain("signing in…");
    act(() => emit({ kind: "code", code: "8F3C-21AB", url: "https://github.com/login/device" }));
    expect(screen.getByTestId("addp-code").textContent).toBe("8F3C-21AB");
    // the app opens the page itself: gh only prints it when its output is a pipe
    expect(m.openUrl).toHaveBeenCalledTimes(1);
    expect(m.openUrl).toHaveBeenCalledWith("https://github.com/login/device");
    expect(screen.getByTestId("addp-gh-signing").textContent).toContain("Waiting for GitHub… This closes by itself when you approve it there.");
    fireEvent.click(screen.getByText("Open the page again"));
    expect(m.openUrl).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("addp-primary")).toBeNull();
    await act(async () => login.resolve({ state: "signed_in", login: "mock-user" }));
    await listLoaded();
    expect(m.ghRepos).toHaveBeenCalled();
  });

  it("a sign-in that fails or is cancelled goes back to the sign-in row with the reason", async () => {
    m.ghState.mockResolvedValue({ state: "signed_out" });
    const login = deferred<unknown>();
    m.ghLogin.mockReturnValue(login.promise);
    renderDialog();
    await waitFor(() => expect(screen.getByTestId("addp-signin")).toBeTruthy());
    fireEvent.click(screen.getByTestId("addp-signin"));
    fireEvent.click(screen.getByTestId("addp-cancel"));
    expect(m.ghLoginCancel).toHaveBeenCalled();
    await act(async () => login.reject("Sign-in cancelled."));
    await waitFor(() => expect(screen.getByTestId("addp-gh-signin").textContent).toContain("Sign-in cancelled."));
  });

  it("gh not installed: the row gives the install command", async () => {
    m.ghState.mockResolvedValue({ state: "missing", install: "brew install gh" });
    renderDialog();
    await waitFor(() => expect(screen.getByTestId("addp-gh-missing")).toBeTruthy());
    expect(screen.getByTestId("addp-gh-missing").textContent).toContain("Install the GitHub CLI to list your repositories");
    expect(screen.getByTestId("addp-gh-missing").textContent).toContain("brew install gh");
    expect(screen.getByText("Copy command")).toBeTruthy();
    expect(screen.getByTestId("addp-gh-head").textContent).toContain("GitHub CLI not found");
    expect(m.ghRepos).not.toHaveBeenCalled();
  });

  it("closes on Esc when nothing runs (T1792); a clone it started keeps running after it closes", async () => {
    const { onClose } = renderDialog();
    await listLoaded();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    cleanup();
    m.cloneRepo.mockReturnValue(new Promise(() => {}));
    renderDialog();
    await listLoaded();
    type("alpha");
    fireEvent.click(primary());
    cleanup();
    expect(m.cloneCancel).not.toHaveBeenCalled();
    expect(useClonesStore.getState().jobs[0]?.state).toBe("running");
    // the gh / git queries it was waiting on are stopped
    expect(m.ghQueriesStop).toHaveBeenCalled();
  });
});
