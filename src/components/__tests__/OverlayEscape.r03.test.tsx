// @vitest-environment jsdom
//
// R03 + R09 (pre-release review 2026-09-29, a11y-1 / a11y-2). The pane's interrupt listener and the
// overlays all listen for Esc on `window`; the interrupt one registers first (at session mount), so
// it saw the key before the overlay and interrupted the busy session under it: one Esc closed the
// subagent view (or the full-size image) AND stopped the turn. The subagent view's Esc also acted
// app-wide - Esc in another pane, or in a dialog, closed it.
//
// Built on the reviewer's own repro (real StreamView + real overlays), with the verdicts flipped.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act, fireEvent, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ listeners: new Map<string, (e: { payload: unknown }) => void>() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (e: { payload: unknown }) => void) => {
    h.listeners.set(name, cb);
    return Promise.resolve(() => h.listeners.delete(name));
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd === "read_claude_md_size") return Promise.resolve(0);
    if (cmd === "list_slash_commands") return Promise.resolve([]);
    return Promise.resolve(null);
  }),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readResumeTranscript: vi.fn(async () => []),
  backfillObservabilityFromTranscript: vi.fn(async () => undefined),
  ptySendKeys: vi.fn(async () => undefined),
}));
vi.mock("react-virtuoso", () => ({ Virtuoso: () => <div data-testid="virtuoso-stub" /> }));
vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentTranscript: vi.fn(async () => ({
    agent_id: "a1",
    path: "/x",
    messages: [],
    agent_type: "gp",
    description: "d",
    model: "m",
    last_activity_ms: 1,
  })),
  listSubagents: vi.fn(async () => []),
}));

import { invoke } from "@tauri-apps/api/core";
import { StreamView } from "@/components/stream-view/StreamView";
import { turnSignal } from "@/components/stream-view/pane-machine";
import { SubagentViewerOverlay, type SubagentTarget } from "@/components/claude/SubagentViewer";
import { ImageLightbox } from "@/components/claude/messages/ImageLightbox";
import { Dialog } from "@/components/ui/Dialog";
import type { Tab } from "@/stores/tabsStore";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;
if (!("scrollTo" in Element.prototype)) {
  (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
}

function tab(id: string): Tab {
  return {
    tabId: `tab-${id}`,
    agentId: id,
    label: id,
    status: "ready",
    overrides: {},
    session: { session_id: `sess-${id}`, working_dir: "/tmp", agent_id: id } as Tab["session"],
  };
}
const A = tab("a");
const B = tab("b");
const TARGET: SubagentTarget = { parentSessionId: "p", agentId: "a1", title: "t", agentType: "gp", state: "running" };

// B391: these cases test where an Esc goes; the "Ask first" guard has its own test (EscConfirm.b391).
beforeEach(() => {
  h.listeners.clear();
  window.localStorage.setItem("cl-esc-confirm-v1", "false");
});
afterEach(() => cleanup());

/** Both sessions busy (a turn started), invoke calls cleared. */
async function startTurns(...tabs: Tab[]) {
  await act(async () => {
    await Promise.resolve();
  });
  for (const t of tabs) {
    act(() => {
      window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: t.session!.session_id, text: "go" } }));
      turnSignal(t.tabId, { kind: "screenLive", now: Date.now() }); // B853: Claude Code works on it
    });
  }
  vi.mocked(invoke).mockClear();
}
const interrupted = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([c]) => c === "interrupt_session")
    .map(([, a]) => (a as { sessionId: string }).sessionId);

async function mountPanes(closeA: () => void, withDialog = false, closeDialog = () => {}) {
  render(
    <>
      <div className="lc-pane" data-testid="pane-A">
        <div className="lc-pane-body">
          <StreamView tab={A} isActive={true} />
          <SubagentViewerOverlay target={TARGET} onClose={closeA} />
        </div>
        <textarea data-testid="composer-A" />
      </div>
      <div className="lc-pane" data-testid="pane-B">
        <StreamView tab={B} isActive={false} />
        <textarea data-testid="composer-B" />
      </div>
      {withDialog && (
        <Dialog ariaLabel="Report" onClose={closeDialog}>
          <textarea data-testid="report-text" />
        </Dialog>
      )}
    </>,
  );
  await startTurns(A, B);
}

describe("R03 - the Esc that closes an overlay does not interrupt the session under it", () => {
  it("subagent view: closed, and the busy parent session keeps running", async () => {
    const close = vi.fn();
    await mountPanes(close);
    fireEvent.keyDown(screen.getByTestId("subagent-viewer"), { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
    expect(interrupted()).toEqual([]);
  });

  it("full-size image: closed, and the active busy session keeps running", async () => {
    const close = vi.fn();
    render(
      <>
        <div className="lc-pane">
          <StreamView tab={A} isActive={true} />
        </div>
        <ImageLightbox
          images={[{ dataUrl: "data:image/png;base64,AA==", path: null, caption: "c" }]}
          index={0}
          origin={null}
          onIndex={() => {}}
          onClose={close}
        />
      </>,
    );
    await startTurns(A);
    (document.activeElement as HTMLElement | null)?.blur?.();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(close).toHaveBeenCalled();
    expect(interrupted()).toEqual([]);
  });

  it("with no overlay, Esc still interrupts the active busy pane (the feature itself)", async () => {
    render(
      <div className="lc-pane">
        <StreamView tab={A} isActive={true} />
      </div>,
    );
    await startTurns(A);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(interrupted()).toEqual(["sess-a"]);
  });
});

describe("R09 - the subagent view's Esc belongs to its pane", () => {
  it("Esc typed in ANOTHER pane's composer leaves pane A's subagent view open", async () => {
    const close = vi.fn();
    await mountPanes(close);
    fireEvent.keyDown(screen.getByTestId("composer-B"), { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
  });

  it("Esc in a dialog closes the dialog, not the subagent view behind it", async () => {
    const close = vi.fn();
    const closeDialog = vi.fn();
    await mountPanes(close, true, closeDialog);
    fireEvent.keyDown(screen.getByTestId("report-text"), { key: "Escape" });
    expect(closeDialog).toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });
});
