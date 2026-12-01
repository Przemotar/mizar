// @vitest-environment jsdom
//
// B622 (E19; B603's verify): Retry under a retryable turn end sends his last message again, once; a
// usage limit offers its reset instead; a final error offers nothing.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ApiErrorActions } from "../claude/messages/ApiErrorActions";
import { COMPOSER_SEND_EVENT, type ComposerSendDetail } from "@/lib/composer-send";
import { cancelResetPlan, useResetPlanStore } from "@/lib/reset-resume";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const tab = { tabId: "t-b622", agentId: "alpha", label: "alpha", status: "ready", overrides: {}, session: { session_id: "s-b622", working_dir: "/mock/alpha", agent_id: "alpha" } } as Tab;
const sent: ComposerSendDetail[] = [];
const onSend = (e: Event) => {
  const d = (e as CustomEvent<ComposerSendDetail>).detail;
  d.handled = true;
  sent.push(d);
};

beforeEach(() => {
  sent.length = 0;
  useTabsStore.setState({ tabs: [tab] } as never);
  window.addEventListener(COMPOSER_SEND_EVENT, onSend);
});
afterEach(() => {
  window.removeEventListener(COMPOSER_SEND_EVENT, onSend);
  cancelResetPlan(tab.tabId);
  cleanup();
});

describe("B622 (E19) - the actions under a turn that ended on an API error", () => {
  it("Retry sends his last message again, once", () => {
    render(<ApiErrorActions msgId="e-retry" info={{ kind: "retryable" }} resend={{ text: "build the page", attachmentPaths: ["/mock/a.png"] }} sessionId="s-b622" />);
    const retry = screen.getByTestId("api-error-retry") as HTMLButtonElement;
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(sent.map((d) => [d.tabId, d.item.text, d.item.attachmentPaths])).toEqual([["t-b622", "build the page", ["/mock/a.png"]]]);
    expect(retry.disabled).toBe(true);
    cleanup();
    render(<ApiErrorActions msgId="e-retry" info={{ kind: "retryable" }} resend={{ text: "build the page", attachmentPaths: [] }} sessionId="s-b622" />);
    fireEvent.click(screen.getByTestId("api-error-retry"));
    expect(sent).toHaveLength(1); // a list that re-mounts the row does not offer it again
  });

  it("a usage limit: its reset, Resume at reset and Snooze until reset - no Retry", () => {
    render(<ApiErrorActions msgId="e-limit" info={{ kind: "usage-limit", resetsAt: Date.now() + 90 * 60_000, limitType: "five_hour" }} resend={{ text: "build the page", attachmentPaths: [] }} sessionId="s-b622" />);
    expect(screen.getByTestId("api-error-reset").textContent).toMatch(/^Session limit · resets .+ \(in 1 h 30 min\)$/);
    expect(screen.queryByTestId("api-error-retry")).toBeNull();
    fireEvent.click(screen.getByTestId("api-error-resume"));
    expect(useResetPlanStore.getState().byTab[tab.tabId]?.kind).toBe("resume");
    expect(screen.getByTestId("api-error-plan").textContent).toMatch(/^Sends your last message again at /);
    expect(sent).toHaveLength(0);
  });

  it("a final error offers nothing", () => {
    const { container } = render(<ApiErrorActions msgId="e-final" info={{ kind: "final" }} resend={{ text: "x", attachmentPaths: [] }} sessionId="s-b622" />);
    expect(container.textContent).toBe("");
  });
});
