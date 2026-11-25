// @vitest-environment jsdom
//
// B183 (23): a dialog that turns into its result - "Report saved" - pops the result's icon (240 ms)
// on that live change; the body swap stays instant; a failed save stays on the form with no result
// icon and no pop; Motion Off: the icon is there, still.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const writeReport = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  reportCapture: () => Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer),
  reportDir: () => Promise.resolve({ dir: "/mock/reports", in_checkout: true }),
  reportFacts: () => Promise.resolve({ version: "0.2.0", transcript_path: null, transcript_note: null, pty_host: "host" }),
  reportUseImage: () => Promise.resolve(undefined),
  writeReport: () => writeReport(),
}));

import { ReportDialogHost } from "@/components/modals/ReportDialog";
import { openReport } from "@/lib/report-events";

const css = readFileSync(join(__dirname, "../../styles.css"), "utf8");

beforeEach(() => {
  cleanup();
  writeReport.mockReset().mockResolvedValue({ md_path: "/mock/reports/x.md", png_paths: ["/mock/reports/x.png"] });
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-motion");
});

async function send() {
  render(<ReportDialogHost />);
  act(() => openReport(null));
  await screen.findByTestId("report-dialog");
  fireEvent.change(screen.getByTestId("report-words"), { target: { value: "The pane froze" } });
  fireEvent.click(screen.getByTestId("report-send"));
}

describe("B183 (23) the result's icon pops", () => {
  it("a save he watches pops the saved icon", async () => {
    await send();
    await screen.findByTestId("report-saved-path");
    const icon = screen.getByTestId("report-saved-icon");
    expect(icon.className).toContain("lc-b183-check");
    expect(css).toMatch(/\.lc-b183-check \{[^}]*animation: lc-check-pop var\(--motion-glide\)/);
  });

  it("a failed save stays on the form: no result icon, no pop", async () => {
    writeReport.mockRejectedValue(new Error("disk full"));
    await send();
    await screen.findByText(/disk full/);
    expect(screen.queryByTestId("report-saved-icon")).toBeNull();
    expect(document.querySelector(".lc-b183-check")).toBeNull();
  });

  it("Motion Off: the icon is there, still", async () => {
    document.documentElement.setAttribute("data-motion", "off");
    await send();
    await screen.findByTestId("report-saved-path");
    expect(screen.getByTestId("report-saved-icon").className).not.toContain("lc-b183-check");
  });
});
