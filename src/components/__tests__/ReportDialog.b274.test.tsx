// @vitest-environment jsdom
// B274 (c) (owner 2026-10-22, his security choice before 0.2): the public GitHub issue a report
// opens leaves the conversation out - no "Last user message" / "Last assistant reply" in the issue
// body. The report file written to reports/ keeps them. FAILS BEFORE: the issue body was the file.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

const openUrl = vi.fn();
const writeReport = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  reportCapture: () => Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer),
  reportDir: () => Promise.resolve({ dir: "/opt/app/reports", in_checkout: false }),
  reportFacts: () => Promise.resolve({ version: "0.2.0", transcript_path: null, transcript_note: null, pty_host: "host" }),
  reportUseImage: () => Promise.resolve(undefined),
  writeReport: (a: unknown) => writeReport(a),
  openUrl: (u: string) => openUrl(u),
  openInDefaultApp: () => Promise.resolve(undefined),
}));
vi.mock("@/lib/report-github", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  PUBLIC_REPO: "someone/app",
}));

import { ReportDialogHost } from "@/components/modals/ReportDialog";
import { openReport, useReportFactsResponder } from "@/lib/report-events";
import { useTabsStore } from "@/stores/tabsStore";

const USER = "please look at the payroll sheet for beta";
const REPLY = "The payroll sheet has three rows for beta";

function PaneStub() {
  useReportFactsResponder("tab1", () => ({ lastUser: USER, lastAssistant: REPLY, model: "opus", effort: "high" }));
  return null;
}

beforeEach(() => {
  cleanup();
  openUrl.mockReset().mockResolvedValue(undefined);
  writeReport.mockReset().mockResolvedValue({ md_path: "/opt/app/reports/x.md", png_paths: ["/opt/app/reports/x.png"] });
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
  useTabsStore.setState({
    tabs: [
      {
        tabId: "tab1",
        agentId: "alpha",
        label: "alpha",
        status: "ready",
        overrides: {},
        session: { session_id: "s1", agent_id: "alpha", working_dir: "/opt/work/alpha", spawned_at: "" },
      },
    ],
    activeTabId: "tab1",
  } as never);
});
afterEach(cleanup);

describe("B274 (c): the public issue leaves the conversation out", () => {
  it("the file keeps the last message and reply; the issue URL carries neither", async () => {
    render(
      <>
        <PaneStub />
        <ReportDialogHost />
      </>,
    );
    act(() => openReport("tab1"));
    await screen.findByTestId("report-dialog");
    fireEvent.change(screen.getByTestId("report-words"), { target: { value: "The pane froze" } });
    fireEvent.click(screen.getByTestId("report-send"));
    await screen.findByTestId("report-saved-path");

    const file = (writeReport.mock.calls[0]![0] as { markdown: string }).markdown;
    expect(file).toContain("## Last user message");
    expect(file).toContain(USER);
    expect(file).toContain(REPLY);

    expect(screen.getByTestId("report-github").textContent).toMatch(/conversation left out/);
    fireEvent.click(screen.getByTestId("report-open-issue"));
    await vi.waitFor(() => expect(openUrl).toHaveBeenCalled()); // B560: the click asks for the home folder first
    const body = decodeURIComponent((openUrl.mock.calls[0]![0] as string).split("&body=")[1]!);
    expect(body).toContain("The pane froze");
    expect(body).not.toContain("payroll");
    expect(body).not.toMatch(/Last user message|Last assistant reply/);
    expect(body).toMatch(/Left out of the public issue/);
  });
});
