// @vitest-environment jsdom
//
// B183 (12): every copy confirms where it was asked. A copy from a surface that closes (the palette,
// a menu) shows the "Copied" chip on the pane it was about, ~1.2 s, taking no focus; with no pane in
// the copy, the active pane shows it. Nothing on a mount. Inline copy buttons morph (B103) instead.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CopiedChip } from "@/components/pane/CopiedChip";
import { CopySwap } from "@/components/ui/CopySwap";
import { ConversationExportButton } from "@/components/session/ConversationExportButton";
import { COPIED_CHIP_MS, confirmCopied } from "@/lib/copied-chip";
import { exportConversation } from "@/lib/pane-actions";
import { useCopied } from "@/lib/use-copied";
import type { RenderedMessage } from "@/lib/claude-session";
import { ArtifactsPanel } from "@/components/pane/ArtifactsPanel";
import { CLOSED_PANEL, useArtifactsStore } from "@/stores/artifactsStore";
import type { Tab } from "@/stores/tabsStore";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const panes = () => (
  <>
    <div data-testid="pane-a"><CopiedChip sessionId="sa" isActive={false} /></div>
    <div data-testid="pane-b"><CopiedChip sessionId="sb" isActive /></div>
  </>
);
const chipIn = (pane: string) => screen.getByTestId(pane).querySelector("[data-testid='copied-chip']");

describe("B183 (12) the Copied chip", () => {
  it("shows on the pane the copy was about, for ~1.2 s, and takes no focus", () => {
    vi.useFakeTimers();
    render(panes());
    expect(chipIn("pane-a")).toBeNull(); // nothing on a mount
    const focused = document.activeElement;
    act(() => confirmCopied("sa"));
    expect(chipIn("pane-a")?.textContent).toBe("Copied");
    expect(chipIn("pane-a")?.getAttribute("role")).toBe("status");
    expect(chipIn("pane-b")).toBeNull();
    expect(document.activeElement).toBe(focused);
    act(() => void vi.advanceTimersByTime(COPIED_CHIP_MS + 10));
    expect(chipIn("pane-a")).toBeNull();
  });

  it("a copy with no pane in it (an agent's path) confirms on the active pane", () => {
    render(panes());
    act(() => confirmCopied());
    expect(chipIn("pane-b")).not.toBeNull();
    expect(chipIn("pane-a")).toBeNull();
  });

  it("the palette's Copy conversation confirms on its pane once the clipboard took it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const msgs: RenderedMessage[] = [{ id: "u1", role: "user", timestamp: 1, finalized: true, contentBlocks: [{ type: "text", text: "hello" }] } as RenderedMessage];
    render(
      <>
        <ConversationExportButton messages={msgs} meta={{ title: "t" } as never} sessionId="sa" />
        {panes()}
      </>,
    );
    await act(async () => {
      exportConversation("sa", "copy");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalled();
    expect(chipIn("pane-a")).not.toBeNull();
  });
});

function InlineCopy() {
  const c = useCopied();
  return (
    <button type="button" onClick={c.flash}>
      <CopySwap copied={c.copied} swapClass={c.swapClass} />
    </button>
  );
}

describe("B183 (12) inline copy buttons morph (B103)", () => {
  it("no motion before use; after a copy the label morphs to a popping check and 'Copied'", () => {
    render(<InlineCopy />);
    const btn = screen.getByRole("button");
    expect(btn.querySelector(".lc-swap-in")).toBeNull();
    fireEvent.click(btn);
    expect(btn.textContent).toBe("Copied");
    expect(btn.querySelector(".lc-swap-in .lc-copy-check")).not.toBeNull();
  });
});

describe("B183 (12) the artifacts panel's Copy link", () => {
  it("the menu closes as it copies, so the pane's chip confirms it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const url = "https://claude.ai/artifact/abc123";
    useArtifactsStore.setState((s) => ({
      panelByTab: { ...s.panelByTab, t1: { ...CLOSED_PANEL, open: true, tab: "artifacts" } },
      bySession: { ...s.bySession, sa: { entries: [{ url, title: "Report", localPath: null, group: "created", at: 1, publishes: 1 }], plan: null, planAt: null, loadedAt: 1, error: null } },
    }));
    const tab = { tabId: "t1", session: { session_id: "sa", working_dir: "/opt/alpha" } } as unknown as Tab;
    render(
      <>
        <ArtifactsPanel tab={tab} />
        {panes()}
      </>,
    );
    fireEvent.click(screen.getByTestId("art-switch"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("art-copy-link"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith(url);
    expect(screen.queryByTestId("art-switch-menu")).toBeNull();
    expect(chipIn("pane-a")).not.toBeNull();
    expect(chipIn("pane-b")).toBeNull();
  });
});
