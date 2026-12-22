// @vitest-environment jsdom
//
// B901 (the outside review before 0.2): what an edit in the file preview is saved into, and that it is
// neither lost nor written over somebody else's.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";

const read = vi.fn();
const writeFile = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFilePreview: (...a: unknown[]) => read(...a),
  writeFile: (...a: unknown[]) => writeFile(...a),
}));

import { FileDrawer } from "../files/FileDrawer";

const WT = "/mock/alpha/.claude/worktrees/w/src/app.ts";
const drawer = (onClose = () => {}) =>
  render(<FileDrawer agentId="alpha" subPath="src/app.ts" cwd="/mock/alpha/.claude/worktrees/w" onClose={onClose} />);
const editor = async () => {
  await waitFor(() => expect(document.querySelector(".cm-editor")).toBeTruthy());
  return EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
};
const type = async (text: string) => {
  const view = await editor();
  act(() => view.dispatch({ changes: { from: 0, insert: text } }));
};
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

beforeEach(() => {
  read.mockResolvedValue({ contents: "one\r\ntwo\r\n", path: WT, root: "session folder" });
  writeFile.mockResolvedValue(undefined);
});
afterEach(async () => {
  // nothing kept for the next test
  const discard = screen.queryByRole("button", { name: "Discard" });
  if (discard) await act(async () => void fireEvent.click(discard));
  cleanup();
  vi.clearAllMocks();
});

describe("B901 the file preview's save", () => {
  it("goes into the file that was read, with its line ends, and names the text it started from", async () => {
    drawer();
    await type("zero ");
    save();
    await waitFor(() => expect(writeFile).toHaveBeenCalledWith("alpha", WT, "zero one\r\ntwo\r\n", "one\r\ntwo\r\n"));
    await screen.findByText(/^saved/);
  });

  it("does not write over a file changed meanwhile: mine or the new one is a choice", async () => {
    writeFile.mockRejectedValueOnce("changed-on-disk");
    drawer();
    await type("mine ");
    save();
    expect((await screen.findByTestId("file-save-error")).textContent).toContain("changed on disk");
    expect((await editor()).state.doc.toString()).toContain("mine one"); // the edit stands
    fireEvent.click(screen.getByRole("button", { name: "Save mine" }));
    await waitFor(() => expect(writeFile).toHaveBeenLastCalledWith("alpha", WT, "mine one\r\ntwo\r\n", undefined));
    await screen.findByText(/^saved/);
  });

  it("loads the new text when that is the choice", async () => {
    writeFile.mockRejectedValueOnce("changed-on-disk");
    drawer();
    await type("mine ");
    save();
    await screen.findByTestId("file-save-error");
    read.mockResolvedValue({ contents: "claude's\n", path: WT, root: "session folder" });
    fireEvent.click(screen.getByRole("button", { name: "Load the new one" }));
    await waitFor(async () => expect((await editor()).state.doc.toString()).toBe("claude's\n"));
    expect(screen.queryByTestId("file-save-error")).toBeNull();
  });

  it("a save that ends after the file was closed leaves no old copy behind", async () => {
    let written = () => {};
    writeFile.mockImplementationOnce(() => new Promise<void>((r) => (written = r)));
    drawer();
    await type("mine ");
    save();
    cleanup();
    await act(async () => written());
    read.mockResolvedValue({ contents: "claude's\n", path: WT, root: "session folder" });
    drawer();
    expect((await editor()).state.doc.toString()).toBe("claude's\n");
    expect(screen.queryByText("modified")).toBeNull();
  });

  it("keeps an unsaved edit when the file is closed, and gives it back", async () => {
    const onClose = vi.fn();
    drawer(onClose);
    await type("kept ");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    cleanup();
    drawer();
    expect((await editor()).state.doc.toString()).toBe("kept one\ntwo\n");
    save(); // still checked against the text it was made from
    await waitFor(() => expect(writeFile).toHaveBeenCalledWith("alpha", WT, "kept one\r\ntwo\r\n", "one\r\ntwo\r\n"));
    await screen.findByText(/^saved/);
  });
});
