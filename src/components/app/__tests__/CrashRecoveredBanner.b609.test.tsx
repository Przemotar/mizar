// @vitest-environment jsdom
// B609: after the view crashed and came back, a row offers a report with the words filled in; once.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

const take = vi.fn();
vi.mock("@/lib/tauri", () => ({ takeCrashNote: () => take() }));

import { CrashRecoveredBanner, crashNoteText } from "../CrashRecoveredBanner";
import { REPORT_OPEN_EVENT } from "@/lib/report-events";

const note = { at: "2026-11-24T14:02:00Z", failure: "renderer", action: "reload" };

describe("E7: a crash the view came back from is offered as a prefilled report", () => {
  beforeEach(() => take.mockReset());

  it("says what failed and what Mizar did", () => {
    expect(crashNoteText(note).row).toMatch(/view crashed at .*page process ended\); Mizar reloaded the view/);
    expect(crashNoteText({ ...note, failure: "browser", action: "restart offered" }).row).toMatch(/browser process ended\); Mizar was restarted/);
  });

  it("opens the report with the words filled in, and the row goes away", async () => {
    take.mockResolvedValue(note);
    const opened: Array<{ tabId: string | null; words?: string }> = [];
    const on = (e: Event) => opened.push((e as CustomEvent).detail);
    window.addEventListener(REPORT_OPEN_EVENT, on);
    render(<CrashRecoveredBanner />);
    await act(async () => {});
    fireEvent.click(screen.getByTestId("crash-recovered-report"));
    window.removeEventListener(REPORT_OPEN_EVENT, on);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.tabId).toBeNull();
    expect(opened[0]!.words).toMatch(/^The window's view crashed at .*What I was doing just before:$/);
    expect(screen.queryByTestId("crash-recovered-banner")).toBeNull();
  });

  it("shows nothing without a note", async () => {
    take.mockResolvedValue(null);
    render(<CrashRecoveredBanner />);
    await act(async () => {});
    expect(screen.queryByTestId("crash-recovered-banner")).toBeNull();
  });
});
