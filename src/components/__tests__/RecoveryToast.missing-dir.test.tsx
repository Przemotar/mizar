// @vitest-environment jsdom
//
// B25 (owner report 2026-09-29) - the banner when a project's folder no longer exists. "Restart"
// would be refused again; the ways out are the two the owner asked for: take the project off the
// list, or point it at another folder.
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { RecoveryToast } from "../pane/RecoveryToast";

const MISSING = "MISSING_DIR: this project's folder does not exist: D:/work/old-project";

afterEach(cleanup);

describe("RecoveryToast - B25 missing folder", () => {
  it("says the folder is gone and offers remove / pick another folder, not Restart", () => {
    const onRemoveProject = vi.fn();
    const onPickFolder = vi.fn();
    render(
      <RecoveryToast
        status="error"
        errorMessage={MISSING}
        onRemoveProject={onRemoveProject}
        onPickFolder={onPickFolder}
        onRestart={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByText("This project's folder does not exist")).toBeTruthy();
    expect(screen.queryByText("Restart")).toBeNull();
    fireEvent.click(screen.getByTestId("missing-dir-remove"));
    expect(onRemoveProject).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("missing-dir-pick"));
    expect(onPickFolder).toHaveBeenCalledOnce();
    expect(screen.getByTestId("refusal-banner").getAttribute("data-refusal-kind")).toBe("missing");
  });
});
