// @vitest-environment jsdom
//
// s839 obs 1 + 8 — the two composer gestures the owner reported on 2026-09-15.
//
//  1. "pasting files does not work - it should paste their paths" (13:57). A Finder Cmd+C
//     pasted the BASENAMES, because that is all a webview `File` object carries. The pasteboard
//     has the real URLs; `clipboard_file_paths` reads them (measured: a Finder copy puts
//     `public.file-url` + `NSFilenamesPboardType` on the general pasteboard, and the reader
//     returns both absolute paths, spaces and non-ASCII intact).
//  8. "when I press Esc, I want the message that is waiting to be sent to come back into the
//     input box" (15:07).

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: vi.fn(async () => {}),
}));

import { PaneInput } from "../pane-input/PaneInput";
import { useQueueStore } from "@/stores/queueStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import type { Tab } from "@/stores/tabsStore";

const OWNER_PAGE = "/Volumes/data/exports/Zoë Müller · Agent systems & engineering.html";
const OWNER_FILES = "/Volumes/data/exports/Zoë Müller · Agent systems & engineering_files";

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/w", agent_id: "worker" } as Tab["session"],
};

const textarea = () => screen.getByRole("textbox") as HTMLTextAreaElement;

/** A paste event carrying FILES, the way a Finder copy arrives: File objects, no paths. */
const pasteFiles = (data: Record<string, string> = {}) =>
  fireEvent.paste(textarea(), {
    clipboardData: {
      items: [],
      files: { length: 2 },
      types: ["Files", "text/plain"],
      getData: (t: string) => data[t] ?? "",
    },
  });

beforeEach(() => {
  useQueueStore.setState({ byTab: {} });
  useAttachmentsStore.setState({ byTab: {} });
  window.localStorage.clear(); // the composer keeps an unsent draft per pane
  invoke.mockReset();
  // `list_files` (the @-picker) is the only other command this component calls.
  invoke.mockResolvedValue([]);
});
afterEach(cleanup);

describe("pasting files copied in Finder", () => {
  // B77 (owner 2026-10-07) SUPERSEDES T1781's "every pasted file is an attachment": a file that is
  // not a picture goes into the message as its path (Claude Code only ever got the path as text,
  // and the chip made a bubble that did not say what went); a picture stays a chip. The hard half
  // (reading the real paths off the pasteboard) is s839's and unchanged.
  it("THE CASE: pasted files that are not pictures land in the text as their quoted paths", async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === "clipboard_file_paths" ? [OWNER_PAGE, OWNER_FILES] : [],
    );
    render(<PaneInput tab={TAB} />);
    pasteFiles({ "text/plain": "Zoë Müller · Agent systems & engineering.html" });
    await vi.waitFor(() => expect(textarea().value).toBe(`"${OWNER_PAGE}" "${OWNER_FILES}"`));
    // ...no chips, and certainly not the bare basename.
    expect(useAttachmentsStore.getState().forTab("tab-1")).toHaveLength(0);
  });

  it("a pasted picture file stays a chip; the other file of the same paste goes into the text", async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === "clipboard_file_paths" ? ["/tmp/shot.png", "/tmp/notes.md"] : [],
    );
    render(<PaneInput tab={TAB} />);
    pasteFiles({});
    await vi.waitFor(() =>
      expect(useAttachmentsStore.getState().forTab("tab-1").map((a) => a.path)).toEqual(["/tmp/shot.png"]),
    );
    expect(textarea().value).toBe("/tmp/notes.md");
  });

  it("uses text/uri-list when the webview offers it, without asking the backend", async () => {
    render(<PaneInput tab={TAB} />);
    pasteFiles({ "text/uri-list": "file:///tmp/a%20b.md" });
    await vi.waitFor(() => expect(textarea().value).toBe('"/tmp/a b.md"'));
    expect(invoke).not.toHaveBeenCalledWith("clipboard_file_paths", expect.anything());
  });

  it("a pasteboard that answers nothing falls back to the plain text — never a silent no-op", async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === "clipboard_file_paths" ? [] : [],
    );
    render(<PaneInput tab={TAB} />);
    pasteFiles({ "text/plain": "report.html" });
    await vi.waitFor(() => expect(textarea().value).toBe("report.html"));
  });

  // T1874 (owner s851 09:47: "Ctrl+V of a file does nothing"). An Explorer copy carries `Files`
  // and NO text/plain, so when the paths could not be read the text fallback inserted "" - the
  // paste did literally nothing. It must say so, naming the files.
  it("an Explorer copy whose paths cannot be read is REPORTED, never a silent no-op", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "clipboard_file_paths" ? [] : []));
    const notices: string[] = [];
    const onMsg = (e: Event) => notices.push((e as CustomEvent<{ text: string }>).detail.text);
    window.addEventListener("lc-system-msg", onMsg);
    render(<PaneInput tab={TAB} />);
    fireEvent.paste(textarea(), {
      clipboardData: {
        items: [{ kind: "file", type: "application/pdf", getAsFile: () => ({ name: "report.pdf" }) }],
        files: [{ name: "report.pdf" }],
        types: ["Files"],
        getData: () => "",
      },
    });
    await vi.waitFor(() => expect(notices.some((t) => t.includes("report.pdf"))).toBe(true));
    window.removeEventListener("lc-system-msg", onMsg);
    expect(textarea().value).toBe("");
  });

  it("an ordinary TEXT paste is untouched — the browser still inserts it (s837 point 12)", () => {
    render(<PaneInput tab={TAB} />);
    const evt = fireEvent.paste(textarea(), {
      clipboardData: {
        items: [],
        files: { length: 0 },
        types: ["text/plain"],
        getData: () => "plain text",
      },
    });
    // `fireEvent` returns false when the handler called preventDefault.
    expect(evt).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith("clipboard_file_paths", expect.anything());
  });
});

describe("Esc with a message waiting to be sent", () => {
  it("THE CASE: the queued text comes back into the composer and leaves the queue", () => {
    useQueueStore.getState().push("tab-1", "check the decorations again", "s1");
    render(<PaneInput tab={TAB} />);
    fireEvent.keyDown(textarea(), { key: "Escape" });
    expect(textarea().value).toBe("check the decorations again");
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(0);
  });

  it("its ATTACHMENTS come back too — the message returns whole", () => {
    useQueueStore.getState().push("tab-1", "look at this file", "s1", undefined, [OWNER_PAGE]);
    render(<PaneInput tab={TAB} />);
    fireEvent.keyDown(textarea(), { key: "Escape" });
    expect(useAttachmentsStore.getState().forTab("tab-1").map((a) => a.path)).toEqual([OWNER_PAGE]);
  });

  it("the NEWEST queued message comes back first — it is the one he just sent", () => {
    useQueueStore.getState().push("tab-1", "first", "s1");
    useQueueStore.getState().push("tab-1", "second", "s1");
    render(<PaneInput tab={TAB} />);
    fireEvent.keyDown(textarea(), { key: "Escape" });
    expect(textarea().value).toBe("second");
    expect(useQueueStore.getState().get("tab-1").map((i) => i.text)).toEqual(["first"]);
  });

  it("a second Esc puts it back untouched, attachments included (s836 point T still holds)", () => {
    useQueueStore.getState().push("tab-1", "look at this file", "s1", undefined, [OWNER_PAGE]);
    render(<PaneInput tab={TAB} />);
    fireEvent.keyDown(textarea(), { key: "Escape" });
    fireEvent.keyDown(textarea(), { key: "Escape" });
    expect(useQueueStore.getState().get("tab-1").map((i) => i.text)).toEqual(["look at this file"]);
    // No duplicate: the copies lifted into the composer are gone again.
    expect(useAttachmentsStore.getState().forTab("tab-1")).toHaveLength(0);
  });

  it("Esc never eats something he is in the middle of typing", () => {
    useQueueStore.getState().push("tab-1", "in the queue", "s1");
    render(<PaneInput tab={TAB} />);
    fireEvent.change(textarea(), { target: { value: "mid-sentence" } });
    fireEvent.keyDown(textarea(), { key: "Escape" });
    expect(textarea().value).toBe("mid-sentence");
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(1);
  });
});
