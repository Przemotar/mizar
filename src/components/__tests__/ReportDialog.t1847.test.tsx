// @vitest-environment jsdom
// T1847: the Report dialog - photograph first, then ask for words, then write one report.
// Owner request 2026-09-28: one built-in folder and a launcher-wide button (works with no pane).
// B5: the user's own image (pasted or picked). B607: several screenshots - an image is ADDED after
// the window capture, each can be removed, and the capture can be put back.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";

const reportCapture = vi.fn();
const reportDir = vi.fn();
const reportFacts = vi.fn();
const reportUseImage = vi.fn();
const writeReport = vi.fn();
const reportDropShot = vi.fn();

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  reportCapture: (...a: unknown[]) => reportCapture(...a),
  reportDropShot: (...a: unknown[]) => reportDropShot(...a),
  reportDir: () => reportDir(),
  reportFacts: (...a: unknown[]) => reportFacts(...a),
  reportUseImage: (...a: unknown[]) => reportUseImage(...a),
  writeReport: (...a: unknown[]) => writeReport(...a),
}));

import { ReportDialogHost } from "@/components/modals/ReportDialog";
import { openReport, useReportFactsResponder } from "@/lib/report-events";
import { useTabsStore } from "@/stores/tabsStore";

function PaneStub() {
  useReportFactsResponder("tab1", () => ({ lastUser: "why is it red", lastAssistant: "a bug", model: "opus", effort: "high" }));
  return null;
}

type WriteArg = { stem: string; markdown: string; shots: number[] };

beforeEach(() => {
  cleanup();
  reportCapture.mockReset().mockResolvedValue(new Uint8Array([137, 80, 78, 71]).buffer);
  reportDir.mockReset().mockResolvedValue({ dir: "/src/launcher/reports", in_checkout: true });
  reportFacts.mockReset().mockResolvedValue({ version: "0.1.0", transcript_path: "/t/s1.jsonl", transcript_note: null, pty_host: "host" });
  reportUseImage.mockReset().mockResolvedValue(undefined);
  reportDropShot.mockReset().mockResolvedValue(undefined);
  writeReport.mockReset().mockResolvedValue({ md_path: "/src/launcher/reports/x.md", png_paths: ["/src/launcher/reports/x.png"] });
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:preview-${++n}`);
  URL.revokeObjectURL = vi.fn();
  useTabsStore.setState({
    tabs: [
      {
        tabId: "tab1",
        agentId: "alpha",
        label: "alpha",
        status: "ready",
        overrides: {},
        session: { session_id: "s1", agent_id: "alpha", working_dir: "/work/alpha", spawned_at: "" },
      },
    ],
    activeTabId: "tab1",
  } as never);
});
afterEach(cleanup);

async function openAndType(tabId: string | null, words = "The send button does nothing") {
  act(() => openReport(tabId));
  await screen.findByTestId("report-dialog");
  fireEvent.change(screen.getByTestId("report-words"), { target: { value: words } });
}

describe("T1847 Report dialog", () => {
  it("captures before it opens, shows the preview and the built-in folder, and writes one report", async () => {
    render(
      <>
        <PaneStub />
        <ReportDialogHost />
      </>,
    );
    act(() => openReport("tab1"));
    await screen.findByTestId("report-dialog");
    expect(reportCapture).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("report-preview").getAttribute("src")).toBe("blob:preview-1");
    expect(screen.getByTestId("report-dir").textContent).toBe("/src/launcher/reports");

    const send = screen.getByTestId("report-send") as HTMLButtonElement;
    expect(send.disabled).toBe(true); // no words yet
    fireEvent.change(screen.getByTestId("report-words"), { target: { value: "The send button does nothing" } });
    fireEvent.click(send);

    await screen.findByTestId("report-saved-path");
    expect(reportFacts).toHaveBeenCalledWith("/work/alpha", "s1");
    const arg = writeReport.mock.calls[0]![0] as WriteArg & { agentId?: string };
    expect(arg.agentId).toBeUndefined(); // the folder is built in, not per agent
    expect(arg.stem).toMatch(/^\d{4}-\d{2}-\d{2}-\d{4}-the-send-button-does-nothing$/);
    expect(arg.shots).toEqual([0]);
    expect(arg.markdown).toContain("The send button does nothing");
    expect(arg.markdown).toContain("- PTY host: host");
    expect(arg.markdown).toContain("```text\nwhy is it red\n```");
    expect(arg.markdown).toContain("- Model: opus / effort: high");
  });

  it("still opens and saves without a screenshot when the capture fails, and says why", async () => {
    reportCapture.mockRejectedValue("screenshots are not supported on this platform yet");
    render(<ReportDialogHost />);
    await openAndType("tab1", "x");
    expect(screen.getByTestId("report-capture-error").textContent).toContain("not supported on this platform");
    fireEvent.click(screen.getByTestId("report-send"));
    await waitFor(() => expect(writeReport).toHaveBeenCalledTimes(1));
    const arg = writeReport.mock.calls[0]![0] as WriteArg;
    expect(arg.shots).toEqual([]);
    expect(arg.markdown).toContain("Capture failed: screenshots are not supported on this platform yet");
  });

  it("ignores a request for a pane that does not exist", async () => {
    render(<ReportDialogHost />);
    act(() => openReport("nope"));
    await new Promise((r) => setTimeout(r, 30));
    expect(reportCapture).not.toHaveBeenCalled();
    expect(screen.queryByTestId("report-dialog")).toBeNull();
  });

  it("opens launcher-wide when no pane is active and says so in the report", async () => {
    render(<ReportDialogHost />);
    await openAndType(null, "the sidebar flickers");
    fireEvent.click(screen.getByTestId("report-send"));
    await waitFor(() => expect(writeReport).toHaveBeenCalledTimes(1));
    const arg = writeReport.mock.calls[0]![0] as WriteArg;
    expect(reportFacts).toHaveBeenCalledWith(null, null);
    expect(arg.markdown).toContain("- No pane was active when the report was opened.");
    expect(arg.markdown).toContain("- Agent: unknown");
  });
});

describe("B5 / B607: own images and several screenshots", () => {
  const shotCount = () => screen.getByTestId("report-shot-count").textContent;

  it("E8: a picked image is added after the window capture; both are written, in order", async () => {
    render(<ReportDialogHost />);
    await openAndType("tab1");
    const file = new File([new Uint8Array([255, 216, 255])], "shot.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByTestId("report-image-file"), { target: { files: [file] } });
    await waitFor(() => expect(reportUseImage).toHaveBeenCalledTimes(1));
    expect(reportUseImage.mock.calls[0]!.slice(1)).toEqual(["image/jpeg", 1]);
    await waitFor(() => expect(screen.getByTestId("report-preview").getAttribute("src")).toBe("blob:preview-2"));
    expect(shotCount()).toBe("2 attached");
    expect(screen.getAllByTestId("report-shot")).toHaveLength(2);

    fireEvent.click(screen.getByTestId("report-send"));
    await waitFor(() => expect(writeReport).toHaveBeenCalledTimes(1));
    const arg = writeReport.mock.calls[0]![0] as WriteArg;
    expect(arg.shots).toEqual([0, 1]);
    expect(arg.markdown).toContain("2 screenshots, in order: 1 a capture of the whole launcher window (Window capture); 2 an image the user attached (shot.jpg)");
  });

  it("E8: Capture the window again adds a shot, taken while the dialog stepped aside", async () => {
    render(<ReportDialogHost />);
    await openAndType("tab1");
    fireEvent.click(screen.getByTestId("report-shot-add"));
    fireEvent.click(screen.getByTestId("report-capture-again"));
    await waitFor(() => expect(reportCapture).toHaveBeenCalledTimes(2));
    expect(reportCapture.mock.calls[1]).toEqual([1]);
    await waitFor(() => expect(screen.getAllByTestId("report-shot")).toHaveLength(2));
    expect(screen.getByTestId("report-shots").textContent).toContain("2");
    fireEvent.click(screen.getByTestId("report-send"));
    await waitFor(() => expect(writeReport).toHaveBeenCalledTimes(1));
    expect((writeReport.mock.calls[0]![0] as WriteArg).shots).toEqual([0, 1]);
  });

  it("a pasted image is added; the capture removed and put back goes first again", async () => {
    render(<ReportDialogHost />);
    await openAndType("tab1");
    const file = new File([new Uint8Array([137, 80])], "clip.png", { type: "image/png" });
    fireEvent.paste(screen.getByTestId("report-words"), {
      clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => file }] },
    });
    await waitFor(() => expect(screen.getAllByTestId("report-shot")).toHaveLength(2));
    expect(screen.queryByTestId("report-use-capture")).toBeNull();
    fireEvent.click(screen.getAllByTestId("report-shot-remove")[0]!);
    await waitFor(() => expect(screen.getAllByTestId("report-shot")).toHaveLength(1));
    expect(reportDropShot).toHaveBeenCalledWith(0);
    fireEvent.click(await screen.findByTestId("report-use-capture"));
    await waitFor(() => expect(reportUseImage).toHaveBeenCalledTimes(2));
    expect(reportUseImage.mock.calls[1]!.slice(1)).toEqual(["image/png", 0]);
    await waitFor(() => expect(screen.queryByTestId("report-use-capture")).toBeNull());

    fireEvent.click(screen.getByTestId("report-send"));
    await waitFor(() => expect(writeReport).toHaveBeenCalledTimes(1));
    expect((writeReport.mock.calls[0]![0] as WriteArg).shots).toEqual([0, 1]);
  });

  it("every shot removed: the report is saved without one and says it was left out", async () => {
    render(<ReportDialogHost />);
    await openAndType("tab1");
    fireEvent.click(screen.getAllByTestId("report-shot-remove")[0]!);
    await waitFor(() => expect(shotCount()).toBe("none attached"));
    fireEvent.click(screen.getByTestId("report-send"));
    await waitFor(() => expect(writeReport).toHaveBeenCalledTimes(1));
    const arg = writeReport.mock.calls[0]![0] as WriteArg;
    expect(arg.shots).toEqual([]);
    expect(arg.markdown).toContain("left out by the user");
  });

  it("an image the backend refuses is not added and says why", async () => {
    reportUseImage.mockRejectedValue("unsupported image type: \"image/svg+xml\"");
    render(<ReportDialogHost />);
    await openAndType("tab1");
    const file = new File(["<svg/>"], "x.svg", { type: "image/svg+xml" });
    fireEvent.change(screen.getByTestId("report-image-file"), { target: { files: [file] } });
    expect((await screen.findByTestId("report-image-error")).textContent).toContain("unsupported image type");
    expect(screen.getByTestId("report-preview").getAttribute("src")).toBe("blob:preview-1");
    expect(screen.getAllByTestId("report-shot")).toHaveLength(1);
  });
});

// R14 (review 2026-09-29): Esc closed the dialog AND threw the typed report away.
describe("R14 - closing the report keeps what was typed", () => {
  it("Esc closes; the next open has the words back; a sent report starts empty", async () => {
    render(<ReportDialogHost />);
    await openAndType("tab1", "half a report");
    fireEvent.keyDown(screen.getByTestId("report-words"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("report-dialog")).toBeNull());
    act(() => openReport("tab1"));
    await screen.findByTestId("report-dialog");
    expect((screen.getByTestId("report-words") as HTMLTextAreaElement).value).toBe("half a report");
    fireEvent.click(screen.getByTestId("report-send"));
    await screen.findByTestId("report-saved-path");
  });
});
