// @vitest-environment jsdom
//
// T1848 (owner s850): the preview header's "Open in default app" hands the ABSOLUTE path the
// preview read to the OS, and a failure is shown in the panel, never swallowed.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const openInDefaultApp = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFilePreview: () => Promise.resolve({ contents: "<p>hi</p>", path: "/work/alpha/site/index.html", root: "agent root" }),
  readFileBase64: vi.fn(),
  writeFile: vi.fn(),
  openInDefaultApp: (p: string) => openInDefaultApp(p),
}));

import { FileDrawer } from "../files/FileDrawer";

afterEach(() => {
  cleanup();
  openInDefaultApp.mockReset();
});

describe("T1848 Open in default app", () => {
  it("opens the absolute path the preview resolved, not the relative one it was given", async () => {
    openInDefaultApp.mockResolvedValue(undefined);
    render(<FileDrawer agentId="alpha" subPath="site/index.html" onClose={() => {}} />);
    const btn = (await screen.findByTestId("file-open-default")) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false));
    fireEvent.click(btn);
    expect(openInDefaultApp).toHaveBeenCalledWith("/work/alpha/site/index.html");
    expect(screen.queryByTestId("file-open-default-error")).toBeNull();
  });

  it("shows the reason when the OS refuses", async () => {
    openInDefaultApp.mockRejectedValue("Could not open x: no application is associated with this file type (code 31).");
    render(<FileDrawer agentId="alpha" subPath="site/index.html" onClose={() => {}} />);
    const btn = (await screen.findByTestId("file-open-default")) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false));
    fireEvent.click(btn);
    const err = await screen.findByTestId("file-open-default-error");
    expect(err.textContent).toContain("no application is associated");
  });
});
