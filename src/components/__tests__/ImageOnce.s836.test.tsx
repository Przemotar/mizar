// @vitest-environment jsdom
//
// s836 point D — one picture, one thumbnail.
//
// The owner's screenshot (20:18): a single message with `[Image #14]` carried THREE identical
// thumbnails. One transcript record reaches the renderer through several doors - the inline
// `image` blocks, the `[Image: source: <path>]` row, and the composer's own optimistic bubble -
// and each door used to build its own message. This file drives the real transport path
// (`claude-stream:<id>` -> parseStreamLine -> handleEvent) and counts what lands in the list.
//
// The harness is the one from StreamView.test.tsx (s829); the mocks are what the list needs to
// render at all in jsdom, nothing about images is stubbed.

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
  // A path-shaped image asks the backend for its bytes; here it is simply not on this machine, so
  // the bubble renders its "not here" state - still exactly ONE element per picture.
  readFileBase64: vi.fn(async () => {
    throw new Error("FILE_NOT_FOUND");
  }),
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

const SESSION_ID = "sess-img-1";
const TAB: Tab = {
  tabId: "tab-img",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/tmp", agent_id: "agent" } as Tab["session"],
};

const PNG = "data:image/png;base64,AAAA";

function userRecord(content: unknown[]) {
  return JSON.stringify({ type: "user", message: { role: "user", content } });
}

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

describe("a message with images renders each picture exactly once", () => {
  it("THE REGRESSION: text + one inline image is ONE thumbnail, not two", async () => {
    await mount();
    pushStdout(
      userRecord([
        { type: "text", text: "look at this screenshot" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      ]),
    );
    const imgs = screen.getAllByRole("img").filter((el) => el.getAttribute("src") === PNG);
    expect(imgs).toHaveLength(1);
    expect(screen.getAllByText("look at this screenshot")).toHaveLength(1);
  });

  it("the same picture arriving twice in one record is still one thumbnail", async () => {
    await mount();
    pushStdout(
      userRecord([
        { type: "text", text: "the same thing twice" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      ]),
    );
    expect(screen.getAllByRole("img").filter((el) => el.getAttribute("src") === PNG)).toHaveLength(1);
  });

  it("two DIFFERENT pictures both survive the dedup", async () => {
    await mount();
    pushStdout(
      userRecord([
        { type: "text", text: "two different ones" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "BBBB" } },
      ]),
    );
    const srcs = screen
      .getAllByRole("img")
      .map((el) => el.getAttribute("src"))
      .filter((src): src is string => Boolean(src?.startsWith("data:image/png")));
    expect(srcs).toEqual([PNG, "data:image/png;base64,BBBB"]);
  });

  it("the composer's optimistic bubble gets the thumbnail instead of a second bubble", async () => {
    await mount();
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", {
          detail: { sessionId: SESSION_ID, text: "my text", attachmentPaths: [] },
        }),
      );
    });
    pushStdout(
      userRecord([
        { type: "text", text: "my text" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      ]),
    );
    expect(screen.getAllByText("my text")).toHaveLength(1);
    expect(screen.getAllByRole("img").filter((el) => el.getAttribute("src") === PNG)).toHaveLength(1);
  });

  it("a text-free record still gets its own image bubble", async () => {
    await mount();
    pushStdout(
      userRecord([{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }]),
    );
    expect(screen.getAllByRole("img").filter((el) => el.getAttribute("src") === PNG)).toHaveLength(1);
  });
});
