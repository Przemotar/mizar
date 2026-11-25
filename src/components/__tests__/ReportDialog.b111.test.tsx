// @vitest-environment jsdom
// B111 (owner 2026-10-09: "in production it should go to GitHub"): an INSTALLED copy's saved report
// offers a prefilled GitHub issue and the files to drag into it; a source checkout's report goes
// to its `reports/` folder only, as before.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

// A Windows path built from parts (a literal backslash path is easy to mangle in transit).
const WIN = (...rest: string[]) => ["C:", "Users", "alpha", "AppData", "reports", ...rest].join(String.fromCharCode(92));
const reportDir = vi.fn();
const openUrl = vi.fn();
const openInDefaultApp = vi.fn();

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  reportCapture: () => Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer),
  reportDir: () => reportDir(),
  reportFacts: () => Promise.resolve({ version: "0.2.0", transcript_path: null, transcript_note: null, pty_host: "host" }),
  reportUseImage: () => Promise.resolve(undefined),
  writeReport: () => Promise.resolve({ md_path: WIN("x.md"), png_paths: [WIN("x.png")] }),
  openUrl: (u: string) => openUrl(u),
  openInDefaultApp: (p: string) => openInDefaultApp(p),
}));
vi.mock("@/lib/report-github", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  PUBLIC_REPO: "someone/app",
}));

import { ReportDialogHost } from "@/components/modals/ReportDialog";
import { openReport } from "@/lib/report-events";

beforeEach(() => {
  cleanup();
  reportDir.mockReset();
  openUrl.mockReset().mockResolvedValue(undefined);
  openInDefaultApp.mockReset().mockResolvedValue(undefined);
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

async function saveReport() {
  render(<ReportDialogHost />);
  act(() => openReport(null));
  await screen.findByTestId("report-dialog");
  fireEvent.change(screen.getByTestId("report-words"), { target: { value: "The pane froze\nafter a resume" } });
  fireEvent.click(screen.getByTestId("report-send"));
  await screen.findByTestId("report-saved-path");
}

describe("B111: a report from an installed copy goes to GitHub", () => {
  it("offers the prefilled issue and the files, and the issue carries the maintainer's words without his home folder", async () => {
    reportDir.mockResolvedValue({ dir: WIN(), in_checkout: false });
    await saveReport();
    fireEvent.click(screen.getByTestId("report-open-issue"));
    await vi.waitFor(() => expect(openUrl).toHaveBeenCalled()); // B560: the click asks for the home folder first
    const url = openUrl.mock.calls[0]![0] as string;
    expect(url.startsWith("https://github.com/someone/app/issues/new?title=The%20pane%20froze&body=")).toBe(true);
    expect(decodeURIComponent(url)).not.toMatch(/alpha/);
    fireEvent.click(screen.getByTestId("report-show-files"));
    expect(openInDefaultApp).toHaveBeenCalledWith(WIN());
  });

  it("a source checkout's report stays in its folder - no GitHub step", async () => {
    reportDir.mockResolvedValue({ dir: "/src/launcher/reports", in_checkout: true });
    await saveReport();
    expect(screen.queryByTestId("report-open-issue")).toBeNull();
    expect(screen.queryByTestId("report-github")).toBeNull();
  });
});
