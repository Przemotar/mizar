// @vitest-environment jsdom
// macOS keeps its own switch for an app's notifications: off there, the page says so and leads to it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ipc = vi.hoisted(() => ({ permission: "off" as string | null, opened: 0 }));
vi.mock("@/lib/ipc/sessions", () => ({
  bannerPermission: () => Promise.resolve(ipc.permission),
  openBannerSettings: () => Promise.resolve(void ipc.opened++),
}));

import { NotificationsSection } from "@/components/settings/NotificationsSection";
import { DEFAULT_ATTENTION_SETTINGS } from "@/lib/attention";

const show = () => render(<NotificationsSection prefs={DEFAULT_ATTENTION_SETTINGS} update={() => {}} />);
afterEach(cleanup);

describe("notifications macOS holds back", () => {
  it("says so, opens System Settings, and goes once they are on", async () => {
    ipc.permission = "off";
    show();
    const row = await screen.findByTestId("notify-macos-off");
    expect(row.textContent).toContain("macOS shows no notifications from Mizar");
    fireEvent.click(screen.getByText("Open System Settings"));
    expect(ipc.opened).toBe(1);
    ipc.permission = "on";
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByTestId("notify-macos-off")).toBeNull());
  });

  it.each(["on", "unasked", null])("says nothing when the answer is %s", async (p) => {
    ipc.permission = p;
    show();
    await Promise.resolve();
    expect(screen.queryByTestId("notify-macos-off")).toBeNull();
  });
});
