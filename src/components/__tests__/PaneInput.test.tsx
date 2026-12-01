// @vitest-environment jsdom
//
// Covers PaneInput send-gating — the message-input write surface. Follows the
// repo's existing tauri-mock convention (cf. AssistantTextMessage / ResumeList
// tests): mock `invoke` so the mount-time `list_slash_commands` call resolves.
// Scope is the core gating (send disabled when empty / enabled on text) + the
// the composer affordances — not the full send→queue/writeSession path.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue([]), // list_slash_commands → []
}));

// T1419 #32 (s701): /clear must CLEAR, not KILL. The launcher used to implement it as "close the tab
// and spawn a fresh session" — a destructive act triggered by a non-destructive command, throwing
// away the session id, the transcript and the user's place in the work. These pin the corrected
// contract at the two seams that can regress it: the write path (the real command reaches the TUI)
// and the tab store (the session is NOT closed).
const writeSession = vi.fn(async (_sessionId: string, _data: string) => {});
const guardCcGlobalDefault = vi.fn(async () => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (sessionId: string, data: string) => writeSession(sessionId, data),
  guardCcGlobalDefault: (...a: unknown[]) => guardCcGlobalDefault(...(a as [])),
}));
const closeTab = vi.fn(async () => {});
vi.mock("@/stores/tabsStore", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  const store = actual.useTabsStore as unknown as { getState: () => unknown };
  return {
    ...actual,
    useTabsStore: Object.assign(
      (sel: (s: unknown) => unknown) => sel({ ...(store.getState() as object), closeTab }),
      { getState: () => ({ ...(store.getState() as object), closeTab }) },
    ),
  };
});

import { PaneInput } from "../pane-input/PaneInput";
import type { Tab } from "@/stores/tabsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useQueueStore } from "@/stores/queueStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { resetStoresBetweenTests } from "@/__tests__/helpers/reset-stores";
import { COMPOSER_SELECTOR } from "@/lib/testids";

// s837 point 26: a send marks the tab BUSY in the shared activity store, and a busy pane queues the
// next message instead of writing it. Every test here sends into the same tab id, so whichever
// asserted a write ran second lost it to the queue — red at random under `--sequence.shuffle`.
resetStoresBetweenTests(usePaneActivityStore, useQueueStore, useAttachmentsStore);

// A live session is required to send (gating is `(!text && !attachments) || !tab.session`).
const SESSION = { session_id: "s1", working_dir: "/tmp", agent_id: "alpha" } as Tab["session"];
const TAB: Tab = {
  tabId: "tab-1",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: SESSION,
};
const TAB_NO_SESSION: Tab = { ...TAB, session: null };

afterEach(cleanup);

// s837 point 16: the e2e probe types into the composer through `COMPOSER_SELECTOR`. It runs
// out-of-process against a live app, so nothing else would notice if the render stopped carrying
// that id — the probe's send step simply failed, as it had been doing against a selector the app
// never had. This test reads the SAME constant the probe imports.
describe("the composer the e2e probe types into", () => {
  it("is in the render, addressable by the shared selector", () => {
    const { container } = render(<PaneInput tab={TAB} />);
    const composer = container.querySelector(COMPOSER_SELECTOR);
    expect(composer).toBeTruthy();
    expect(composer!.tagName).toBe("TEXTAREA");
  });
});

describe("PaneInput — send gating (T630 write-surface coverage)", () => {
  it("send is disabled on empty input and enabled once text is typed (with a live session)", () => {
    render(<PaneInput tab={TAB} />);
    const send = screen.getByTestId("composer-send") as HTMLButtonElement;
    expect(send.getAttribute("aria-disabled")).toBe("true");

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "hello" } });
    expect(send.getAttribute("aria-disabled")).toBeNull();
  });

  it("send stays disabled with text but no live session (can't send into nothing)", () => {
    render(<PaneInput tab={TAB_NO_SESSION} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello" } });
    expect(screen.getByTestId("composer-send").getAttribute("aria-disabled")).toBe("true");
  });

  // L15 point 7 (owner ruling s845): the Prompt check (🧠) affordance is GONE - the feature was
  // seven local regex heuristics from the s185 MVP, never used; the in-session `wow-boost` skill is
  // the real prompt improver. The composer must not grow it back.
  it("no prompt-check affordance exists, at any length", () => {
    render(<PaneInput tab={TAB} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "this is a clearly longer prompt over twenty chars" } });
    expect(screen.queryByTitle(/prompt check/i)).toBeNull();
  });

  // T1419 #32 (s701) — the corrected /clear contract.
  it("/clear clears the CONTEXT and keeps the session alive (it used to kill and respawn it)", async () => {
    render(<PaneInput tab={TAB} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "/clear" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", "/clear"));
    // The load-bearing half: the session must SURVIVE. Closing it would discard the session id and
    // the transcript in response to a command that promises only to drop the context.
    expect(closeTab).not.toHaveBeenCalled();
  });

  // T1789 (s847) — `/config` answered with a NOTE: "edit ~/.claude/settings.json in your preferred
  // editor", "run `claude config` in a terminal". REPRODUCED LIVE in the audit instance before this
  // change (the note is in the pane's own text), and it is the one thing the owner's ruling
  // (s847 08:59) forbids for a Claude-Code-owned screen — custom UI in the launcher, never a
  // signpost to somewhere else. The other three screens in that ruling already have cards:
  // /permissions and /mcp open the inspector, /model opens the picker.
  it("/config opens the inspector's Config tab instead of printing a note about an editor", async () => {
    const openInspector = vi.fn();
    window.addEventListener("lc-open-cc-inspector", openInspector);
    const { container } = render(<PaneInput tab={{ ...TAB, tabId: "tab-config" }} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "/config" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(openInspector).toHaveBeenCalled());
    const detail = (openInspector.mock.calls[0]![0] as CustomEvent).detail;
    expect(detail.tab).toBe("config");
    // The note must be gone, not merely joined by a card.
    expect(container.textContent).not.toContain("preferred editor");
    expect(container.textContent).not.toContain("claude config");
    window.removeEventListener("lc-open-cc-inspector", openInspector);
  });

  // s825-fix2 C4 — `/model <arg>` used to be swallowed whole: the field cleared, no dialog opened,
  // nothing reached the transcript and the pane stayed on its old model (sweep row 11). CC switches
  // in place on `/model <alias>`, so the argument form is forwarded.
  it("/model <alias> is forwarded to the session, not swallowed", async () => {
    const openPicker = vi.fn();
    window.addEventListener("lc-open-model-picker", openPicker);
    render(<PaneInput tab={TAB} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "/model sonnet" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", "/model sonnet"));
    expect(openPicker).not.toHaveBeenCalled();
    window.removeEventListener("lc-open-model-picker", openPicker);
  });

  // B255 (owner 2026-10-19: "it changes, but at once restores it globally"): replaces the s827
  // consent step. CC also saves a `/model` as its GLOBAL default; the guard that puts it back is
  // armed before the command goes out, and no dialog asks first.
  it("arms the global-default guard BEFORE /model goes out, with no consent step", async () => {
    writeSession.mockClear();
    guardCcGlobalDefault.mockClear();
    render(<PaneInput tab={{ ...TAB, tabId: "tab-guard" }} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "/model haiku" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", "/model haiku"));
    expect(guardCcGlobalDefault).toHaveBeenCalled();
    expect(guardCcGlobalDefault.mock.invocationCallOrder[0]!).toBeLessThan(writeSession.mock.invocationCallOrder.at(-1)!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // B250 B9 (QA run C27): an unknown model name is said to be unknown; Claude Code's answer follows.
  it("says when a /model name is not in the installed Claude Code's list", async () => {
    const notes: string[] = [];
    const on = (e: Event) => notes.push((e as CustomEvent<{ text: string }>).detail.text);
    window.addEventListener("lc-system-msg", on);
    try {
      render(<PaneInput tab={{ ...TAB, tabId: "tab-b9" }} />);
      const textarea = screen.getAllByRole("textbox").at(-1)!;
      fireEvent.change(textarea, { target: { value: "/model claude-qa-missing-model-9" } });
      fireEvent.keyDown(textarea, { key: "Enter" });
      await vi.waitFor(() => expect(notes.some((n) => /not a model the installed Claude Code lists/.test(n))).toBe(true));
      notes.length = 0;
      fireEvent.change(textarea, { target: { value: "/model sonnet" } });
      fireEvent.keyDown(textarea, { key: "Enter" });
      await vi.waitFor(() => expect(notes.some((n) => n.startsWith("model →"))).toBe(true));
      expect(notes.some((n) => /not a model/.test(n))).toBe(false);
    } finally {
      window.removeEventListener("lc-system-msg", on);
    }
  });

  it("a short model id is sent in the CLI-valid form the picker uses", async () => {
    render(<PaneInput tab={TAB} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "/model haiku-4-5" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    // s691 22:51 (user-caught): the raw short id yields "Model 'haiku-4-5' not found" in the TUI.
    await vi.waitFor(() =>
      expect(writeSession).toHaveBeenCalledWith("s1", "/model claude-haiku-4-5"),
    );
  });

  it("bare /model still opens the launcher's own overlay (the TUI screen can't be drawn)", async () => {
    const openPicker = vi.fn();
    window.addEventListener("lc-open-model-picker", openPicker);
    writeSession.mockClear(); // the mock is shared across this file's tests
    render(<PaneInput tab={TAB} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "/model" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(openPicker).toHaveBeenCalled());
    expect(writeSession).not.toHaveBeenCalledWith("s1", expect.stringContaining("/model "));
    window.removeEventListener("lc-open-model-picker", openPicker);
  });

  // s825-fix2 C5 — `/cost` and `/compact` were the only two commands the launcher answered FOR
  // Claude Code, with `-p`-era text (one of them pointing at a repo-specific log path). The sweep
  // found zero trace of either in the transcript: CC never received them.
  it("/cost is forwarded to Claude Code instead of being answered locally", async () => {
    const sysMsg = vi.fn();
    window.addEventListener("lc-system-msg", sysMsg);
    writeSession.mockClear();
    render(<PaneInput tab={TAB} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "/cost" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", "/cost"));
    expect(sysMsg).not.toHaveBeenCalled();
    window.removeEventListener("lc-system-msg", sysMsg);
  });

  // s827 re-sweep (CC 2.1.263, live): `/cost` became a FULL-SCREEN TUI view, like `/usage`. It is
  // still never answered locally — but it must travel the full-screen route: raw terminal opened,
  // an immediate notice, and the write done here so the caller never opens an optimistic turn that
  // nothing can close (measured: the pane spun `Pollinating… 2m 25s` on the forward-only path).
  // T1794 (s847 batch-8) RETARGETED: the same send, the opposite expectation about the terminal.
  // `/cost` (and `/usage`) now get the launcher's own card, so the raw terminal must NOT be thrown
  // open - that note was the owner's F26 complaint, one ruling later. What must not change is the
  // rest: CC receives the command, the pane says what is coming, and no optimistic turn is opened.
  it("/cost is answered by a card, never by the raw terminal, and starts no turn nothing ends", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "list_slash_commands" ? [{ name: "cost", description: "", kind: "builtin" }] : [],
    );
    const sysMsg = vi.fn();
    const rawTerm = vi.fn();
    const localMsg = vi.fn();
    window.addEventListener("lc-system-msg", sysMsg);
    window.addEventListener("lc-open-debug-terminal", rawTerm);
    window.addEventListener("lc-local-user-msg", localMsg);
    writeSession.mockClear();
    render(<PaneInput tab={{ ...TAB, tabId: "tab-cost-fullscreen" }} />);
    const textarea = screen.getByRole("textbox");
    // The builtin list arrives asynchronously (`list_slash_commands`); sending before it lands
    // would exercise the unknown-command path instead of the one under test.
    fireEvent.change(textarea, { target: { value: "/cost" } });
    await screen.findByText("/cost");
    // A trailing space closes the popover, which otherwise autocompletes on the first Enter.
    fireEvent.change(textarea, { target: { value: "/cost " } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", "/cost"));
    expect(rawTerm, "T1794: a CC-owned screen gets a card here, never the raw terminal").not.toHaveBeenCalled();
    expect(sysMsg).toHaveBeenCalled();
    expect(localMsg).not.toHaveBeenCalled();
    window.removeEventListener("lc-system-msg", sysMsg);
    window.removeEventListener("lc-open-debug-terminal", rawTerm);
    window.removeEventListener("lc-local-user-msg", localMsg);
    vi.mocked(invoke).mockResolvedValue([]);
  });

  // T1769 point 2 (owner, s845 15:59) - `/context` writes its answer
  // into the pane as a `▸ … — local TUI command` block, and it used to throw the raw terminal open
  // anyway, because EVERY unhandled builtin did. Only the measured full-screen ones may now.
  it.each([
    // [command, the event that proves the command was HANDLED]
    ["context", null],
    ["model", "lc-open-model-picker"],
    ["effort", "lc-open-effort-picker"],
  ])(
    "/%s is handled without opening the raw terminal",
    async (name, handledEvent) => {
      const { invoke } = await import("@tauri-apps/api/core");
      vi.mocked(invoke).mockImplementation(async (cmd: string) =>
        cmd === "list_slash_commands" ? [{ name, description: "", kind: "builtin" }] : [],
      );
      const rawTerm = vi.fn();
      const handled = vi.fn();
      window.addEventListener("lc-open-debug-terminal", rawTerm);
      if (handledEvent) window.addEventListener(handledEvent, handled);
      writeSession.mockClear();
      render(<PaneInput tab={{ ...TAB, tabId: `tab-${name}-no-raw` }} />);
      const textarea = screen.getByRole("textbox");
      fireEvent.change(textarea, { target: { value: `/${name}` } });
      await screen.findByText(`/${name}`);
      fireEvent.change(textarea, { target: { value: `/${name} ` } });
      fireEvent.keyDown(textarea, { key: "Enter" });
      // `/context` is forwarded to Claude Code; `/model` and `/effort` are intercepted by the
      // launcher's own pickers and never reach `writeSession`. Both routes must leave the raw
      // terminal closed, so each waits for its OWN proof that the command was handled.
      if (handledEvent) await vi.waitFor(() => expect(handled).toHaveBeenCalled());
      else await vi.waitFor(() => expect(writeSession).toHaveBeenCalled());
      expect(rawTerm).not.toHaveBeenCalled();
      window.removeEventListener("lc-open-debug-terminal", rawTerm);
      if (handledEvent) window.removeEventListener(handledEvent, handled);
      vi.mocked(invoke).mockResolvedValue([]);
    },
  );

  it("/compact reaches the session instead of a false 'auto-compact is active' notice", async () => {
    const sysMsg = vi.fn();
    window.addEventListener("lc-system-msg", sysMsg);
    writeSession.mockClear();
    // Its own tab id: the previous send marked tab-1 busy in the shared paneActivityStore, and a
    // busy pane QUEUES instead of writing.
    render(<PaneInput tab={{ ...TAB, tabId: "tab-compact" }} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "/compact" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", "/compact"));
    expect(sysMsg).not.toHaveBeenCalled();
    window.removeEventListener("lc-system-msg", sysMsg);
  });

  // s825-fix2 C7 — Ctrl+S stash + draft restore. Measured before this: Ctrl+S left
  // `defaultPrevented: false` and the field untouched, and a remount opened an empty composer.
  it("Ctrl+S stashes the draft, and Ctrl+S on the empty field brings it back", () => {
    window.localStorage.clear();
    render(<PaneInput tab={{ ...TAB, tabId: "tab-stash" }} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "STASH-s825-draft" } });
    fireEvent.keyDown(textarea, { key: "s", ctrlKey: true });
    expect(textarea.value).toBe("");
    expect(screen.getByText("1 stashed · Ctrl+S")).toBeTruthy();
    fireEvent.keyDown(textarea, { key: "s", ctrlKey: true });
    expect(textarea.value).toBe("STASH-s825-draft");
  });

  it("an unsent draft comes back when the pane remounts", async () => {
    window.localStorage.clear();
    const { unmount } = render(<PaneInput tab={{ ...TAB, tabId: "tab-draft" }} />);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "STASH-s825-draft-persist" },
    });
    // The save is debounced (400 ms) so storage stays off the typing hot path.
    await vi.waitFor(() =>
      expect(window.localStorage.getItem("lc-draft:tab-draft")).toBe("STASH-s825-draft-persist"),
    );
    unmount();
    render(<PaneInput tab={{ ...TAB, tabId: "tab-draft" }} />);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
      "STASH-s825-draft-persist",
    );
  });

  // s841 point 8 — the T1429 boot queue is GONE with the readiness gate that produced it.
  //
  // What T1429 protected against (a submit into a booting TUI that never reached the model, while a
  // stray `C` did) was fixed by a gate that then spent three sessions holding the owner's real
  // messages instead - four measured holds, the last of them on a menu that had already been
  // answered. The backend now refuses a write only for a PHYSICAL reason, which no retry can fix,
  // so the composer surfaces it and keeps no hidden copy.
  it("a failed write is surfaced, not queued", async () => {
    const { useQueueStore } = await import("@/stores/queueStore");
    useQueueStore.setState({ byTab: {} });
    writeSession.mockRejectedValueOnce("session not started: no PTY for this session");
    const failures: string[] = [];
    const onFail = (e: Event) =>
      failures.push(String((e as CustomEvent<{ error: string }>).detail.error));
    window.addEventListener("lc-local-send-failed", onFail);

    render(<PaneInput tab={TAB} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "remember 4242" } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    await vi.waitFor(() => expect(failures).toHaveLength(1));
    window.removeEventListener("lc-local-send-failed", onFail);
    expect(useQueueStore.getState().byTab[TAB.tabId] ?? []).toHaveLength(0);
  });

  // s827 (C8) — pasting an image. Measured before this: `PaneInput.tsx` read `getData("text")`
  // only, so a `File(image/png)` on the clipboard changed nothing (no chip, no text, no
  // transcript entry). The bytes go to a file via `save_clipboard_image` and Claude Code gets
  // the path; the composer shows the paste as Claude Code names it.
  it("a pasted image is saved and shown as [Image #1]", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const { useAttachmentsStore } = await import("@/stores/attachmentsStore");
    useAttachmentsStore.setState({ byTab: {} });
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "save_clipboard_image" ? "C:/Temp/claude-launcher-images/clipboard-1.png" : [],
    );

    render(<PaneInput tab={{ ...TAB, tabId: "tab-image" }} />);
    const textarea = screen.getByRole("textbox");
    const file = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
    fireEvent.paste(textarea, {
      clipboardData: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
        getData: () => "",
      },
    });

    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("save_clipboard_image", expect.objectContaining({ mime: "image/png" })),
    );
    // s836 point 20: the paste lands in THIS pane's composer, not in a global queue.
    await vi.waitFor(() =>
      expect(useAttachmentsStore.getState().forTab("tab-image")).toHaveLength(1),
    );
    expect(useAttachmentsStore.getState().forTab("tab-image")[0]!.label).toBe("[Image #1]");
    expect(await screen.findByText("[Image #1]")).toBeTruthy();
    vi.mocked(invoke).mockResolvedValue([]);
  });

  it("a text-only paste is untouched by the image path", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const { useAttachmentsStore } = await import("@/stores/attachmentsStore");
    useAttachmentsStore.setState({ byTab: {} });
    vi.mocked(invoke).mockClear();

    render(<PaneInput tab={{ ...TAB, tabId: "tab-text-paste" }} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.paste(textarea, {
      clipboardData: { items: [{ kind: "string", type: "text/plain", getAsFile: () => null }], getData: () => "hello" },
    });

    expect(invoke).not.toHaveBeenCalledWith("save_clipboard_image", expect.anything());
    expect(useAttachmentsStore.getState().forTab("tab-text-paste")).toHaveLength(0);
  });
});

// T1826 (s849 audit F4): Enter with the slash popover open. Claude Code's TUI runs a COMPLETE
// command on Enter; the launcher completed it instead (`/usage` -> `/usage `), so the first Enter did
// nothing visible. A PARTIAL token still completes (the s804 `/per` case: never send garbage).
describe("PaneInput — Enter with the slash popover open (T1826)", () => {
  async function typed(tabId: string, value: string) {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "list_slash_commands"
        ? [
            { name: "usage", description: "Show plan usage", kind: "builtin" },
            { name: "usage-credits", description: "", kind: "builtin" },
          ]
        : [],
    );
    writeSession.mockClear();
    render(<PaneInput tab={{ ...TAB, tabId }} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value } });
    // The popover is open (its list arrived) before Enter is pressed.
    await screen.findByText("/usage-credits");
    return textarea;
  }

  afterEach(async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockResolvedValue([]);
  });

  it("a complete command sends on the first Enter", async () => {
    const textarea = await typed("tab-t1826-full", "/usage");
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", "/usage"));
  });

  it("a partial command completes and does not send", async () => {
    const textarea = await typed("tab-t1826-partial", "/usa");
    fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(textarea.value).toBe("/usage "));
    expect(writeSession).not.toHaveBeenCalled();
  });
});
