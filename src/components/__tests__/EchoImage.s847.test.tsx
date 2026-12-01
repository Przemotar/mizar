// @vitest-environment jsdom
//
// T1774 (report: this used to work) — THE PASTED IMAGE HAS NO THUMBNAIL.
//
// MEASURED (s847, this worktree): the composer sends the attachment as a PATH appended to the
// payload (`PaneInput` ~480) and the optimistic bubble is built by `appendLocalUserEcho` from TEXT
// ALONE — `stripAttachmentPaths` removes the path and nothing puts the picture back. Every
// thumbnail the launcher has ever drawn for the operator's own message came from Claude Code's
// echo (an inline base64 block, or an `[Image: source: …]` row). When CC takes the path as plain
// words — which is what the owner's session shows, the model ran `Read` on the path — there is no
// image block, so there is no thumbnail anywhere: not on the echo, not on the transcript row.
//
// The launcher HELD the bytes' path the whole time. These tests pin that the echo draws the
// picture from its own attachment list, and that CC's later echo (when it does arrive) still
// yields exactly ONE thumbnail — the dedup is by path.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

const h = vi.hoisted(() => ({
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
}));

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
  // the file the composer just wrote IS on this machine — that is the point of the fix.
  readFileBase64: vi.fn(async () => ({ mime: "image/png", data: "AAAA" })),
}));

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent, context }: {
    data?: unknown[];
    itemContent?: (i: number, d: unknown, ctx: unknown) => unknown;
    context?: unknown;
  }) => (
    <div data-testid="virtuoso-stub">
      {(data ?? []).map((d, i) => (
        <div key={i}>{itemContent?.(i, d, context) as React.ReactNode}</div>
      ))}
    </div>
  ),
}));

import { StreamView } from "../stream-view/StreamView";
import type { Tab } from "@/stores/tabsStore";
import { flushingStreamListener } from "@/__tests__/helpers/stream-records";

const SESSION_ID = "sess-echo-img";
const TAB: Tab = {
  tabId: "tab-echo-img",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/tmp", agent_id: "agent" } as Tab["session"],
};

const IMG_PATH = "/var/folders/T/claude-launcher-images/clipboard-1789886093292.png";

function pushStdout(line: string) {
  const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`));
  if (!cb) throw new Error("no claude-stream listener");
  act(() => {
    cb({ payload: { type: "stdout", line } });
  });
}

async function mount() {
  const r = render(<StreamView tab={TAB} />);
  await act(async () => {
    await Promise.resolve();
  });
  return r;
}

async function sendWithImage(text: string) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent("lc-local-user-msg", {
        detail: {
          sessionId: SESSION_ID,
          text: `${text}\n\n${IMG_PATH}`,
          attachmentPaths: [IMG_PATH],
          msgId: "msg-echo-1",
        },
      }),
    );
  });
  // the thumbnail resolves its bytes through readFileBase64 (a promise)
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** T1785: the bare screenshot — the composer sends the path alone, the operator typed nothing. */
async function sendImageOnly() {
  act(() => {
    window.dispatchEvent(
      new CustomEvent("lc-local-user-msg", {
        detail: {
          sessionId: SESSION_ID,
          text: IMG_PATH,
          attachmentPaths: [IMG_PATH],
          msgId: "msg-echo-bare",
        },
      }),
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;
if (!("scrollTo" in Element.prototype)) {
  (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
}

beforeEach(() => h.listeners.clear());
afterEach(() => cleanup());

describe("T1774 — a pasted image has a thumbnail from the moment it is sent", () => {
  it("THE REGRESSION: the optimistic echo draws the attached picture", async () => {
    await mount();
    await sendWithImage("look at this");
    expect(screen.getAllByTestId("image-thumb")).toHaveLength(1);
    // the path is never printed as words
    expect(screen.queryByText(new RegExp(IMG_PATH.replace(/[/.]/g, "\\$&")))).toBeNull();
    expect(screen.getAllByText("look at this")).toHaveLength(1);
  });

  it("Claude Code taking the path as PLAIN TEXT still leaves one bubble with one thumbnail", async () => {
    await mount();
    await sendWithImage("look at this");
    // CC's transcript row: the typed words plus the raw path, no image block at all
    pushStdout(
      JSON.stringify({
        type: "user",
        message: { role: "user", content: [{ type: "text", text: `look at this\n\n${IMG_PATH}` }] },
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getAllByText("look at this")).toHaveLength(1);
    expect(screen.getAllByTestId("image-thumb")).toHaveLength(1);
  });

  it("CC's own echo of the SAME picture does not add a second thumbnail", async () => {
    await mount();
    await sendWithImage("look at this");
    pushStdout(
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "text", text: `[Image #1]look at this\n\n[Image: source: ${IMG_PATH}]` }],
        },
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getAllByTestId("image-thumb")).toHaveLength(1);
  });

  // T1785 (s847) — A BARE SCREENSHOT, NO WORDS. The wordless case is the one the text comparison
  // cannot see: both sides normalise to the empty string (the composer's side is the path, Claude
  // Code's is `[Image #N]`), so before the `hasPaintedImagesInWindow` / wordless-image guard every
  // caption-less send opened a SECOND bubble next to the thumbnail the composer had just painted.
  it("a caption-less send stays ONE bubble with ONE thumbnail when CC echoes it back", async () => {
    await mount();
    await sendImageOnly();
    expect(screen.getAllByTestId("user-message-images")).toHaveLength(1);
    // CC's echo of a wordless picture: its own marker as the text, its own inline bytes.
    pushStdout(
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [
            { type: "text", text: "[Image #1]" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "BBBB" } },
          ],
        },
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getAllByTestId("user-message-images")).toHaveLength(1);
    expect(screen.getAllByTestId("image-thumb")).toHaveLength(1);
  });

  it("a caption-less send whose echo carries only the inline picture adds no second bubble", async () => {
    await mount();
    await sendImageOnly();
    pushStdout(
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: "BBBB" } },
          ],
        },
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getAllByTestId("user-message-images")).toHaveLength(1);
    expect(screen.getAllByTestId("image-thumb")).toHaveLength(1);
  });

  it("a non-image attachment (a .md file) gets no thumbnail", async () => {
    await mount();
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", {
          detail: {
            sessionId: SESSION_ID,
            text: "read this\n\n/tmp/notes.md",
            attachmentPaths: ["/tmp/notes.md"],
            msgId: "msg-echo-2",
          },
        }),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryAllByTestId("image-thumb")).toHaveLength(0);
  });
});
