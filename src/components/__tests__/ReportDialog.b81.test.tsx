// @vitest-environment jsdom
// B81 (owner request 2026-10-07): the report dialog records a short clip - the NEXT 5 seconds after
// the click - for what a still frame does not show. The dialog hides while it records, comes back
// with the clip, and Save writes it next to the report.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

const reportCapture = vi.fn();
const reportRecordClip = vi.fn();
const writeReport = vi.fn();

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  reportCapture: () => reportCapture(),
  reportDir: () => Promise.resolve({ dir: "/src/launcher/reports", in_checkout: true }),
  reportFacts: () => Promise.resolve({ version: "0.1.0", transcript_path: null, transcript_note: null, pty_host: "host" }),
  reportUseImage: () => Promise.resolve(),
  reportRecordClip: (...a: unknown[]) => reportRecordClip(...a),
  writeReport: (...a: unknown[]) => writeReport(...a),
}));

import { ReportDialogHost, CLIP_SECONDS } from "@/components/modals/ReportDialog";
import { openReport } from "@/lib/report-events";
import { useTabsStore } from "@/stores/tabsStore";

let finishClip: (b: ArrayBuffer) => void = () => {};

beforeEach(() => {
  cleanup();
  reportCapture.mockReset().mockResolvedValue(new Uint8Array([137, 80, 78, 71]).buffer);
  reportRecordClip.mockReset().mockImplementation(() => new Promise<ArrayBuffer>((r) => (finishClip = r)));
  writeReport
    .mockReset()
    .mockResolvedValue({ md_path: "/r/x.md", png_paths: ["/r/x.png"], clip_path: "/r/x-clip.png" });
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:u-${++n}`);
  URL.revokeObjectURL = vi.fn();
  useTabsStore.setState({ tabs: [], activeTabId: null } as never);
});
afterEach(cleanup);

describe("B81 - a clip of the next seconds", () => {
  it("hides the dialog while it records, shows the clip, and Save writes it", async () => {
    render(<ReportDialogHost />);
    act(() => openReport(null));
    await screen.findByTestId("report-dialog");
    fireEvent.change(screen.getByTestId("report-words"), { target: { value: "The row blinks" } });

    expect(CLIP_SECONDS).toBe(5);
    fireEvent.click(screen.getByTestId("report-record-clip"));
    expect(screen.queryByTestId("report-dialog"), "the clip must show the app, not the dialog").toBeNull();
    await vi.waitFor(() => expect(reportRecordClip).toHaveBeenCalledWith(5));

    await act(async () => finishClip(new Uint8Array([137, 80, 78, 71]).buffer));
    await screen.findByTestId("report-dialog");
    expect(screen.getByTestId("report-clip-preview")).toBeTruthy();
    expect((screen.getByTestId("report-words") as HTMLTextAreaElement).value, "the maintainer's words survive").toBe(
      "The row blinks",
    );

    fireEvent.click(screen.getByTestId("report-send"));
    await screen.findByTestId("report-saved-clip");
    expect((writeReport.mock.calls[0]![0] as { withClip: boolean }).withClip).toBe(true);
  });

  it("no clip recorded: Save asks for none", async () => {
    render(<ReportDialogHost />);
    act(() => openReport(null));
    await screen.findByTestId("report-dialog");
    fireEvent.change(screen.getByTestId("report-words"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("report-send"));
    await screen.findByTestId("report-saved-path");
    expect((writeReport.mock.calls[0]![0] as { withClip: boolean }).withClip).toBe(false);
  });

  it("a failed recording says why and keeps the dialog usable", async () => {
    reportRecordClip.mockReset().mockRejectedValue(new Error("the capture did not finish within 10 s"));
    render(<ReportDialogHost />);
    act(() => openReport(null));
    await screen.findByTestId("report-dialog");
    fireEvent.click(screen.getByTestId("report-record-clip"));
    expect((await screen.findByTestId("report-clip-error")).textContent).toContain("it took too long"); // B236 (F38): the reason in a user's words
  });
});
