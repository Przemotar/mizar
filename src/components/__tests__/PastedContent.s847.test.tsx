// @vitest-environment jsdom
//
// T1779 (report: "I typed a lot of text and it somehow pasted the message twice, and the second
// one carried a pasted_content id; what is going on?")
//
// MEASURED on the owner's own record (CC 2.1.278, `2404ffc7-….jsonl` line 31, 1 231 chars,
// neutralised below per build.md 22): a long composer input comes back as a `user` row whose
// content is the STRING
//
//   \n\n<pasted_content id="43da">\n…his text…\n</pasted_content id="43da">\n
//
// — note the CLOSE tag REPEATS the id, which no generic `</pasted_content>` matcher catches. The
// composer's optimistic bubble holds the raw text, the transcript row holds the wrapped text, and
// `normalizeUserEchoText` compared them char for char: no match, two bubbles, the second one
// wearing the tag.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { normalizeUserEchoText, transcriptToRenderedMessages } from "@/lib/message-reducers";
import { parsePastedContent } from "@/lib/paste-snippet";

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

const SESSION_ID = "sess-paste";
const TAB: Tab = {
  tabId: "tab-paste",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/tmp", agent_id: "agent" } as Tab["session"],
};

/** The owner's record, text neutralised, shape byte-for-byte (build.md 22). */
const PASTED_BODY = [
  "Take a look at the 3D side and plan how to approach it, and how to rework it.",
  "Probably the cleanest thing is to build it from scratch, since this is a completely new way of",
  "doing the scene, the presentation and the design. You already have all the dimensions, the",
  "things I tested, the presets and what I want to be adjustable.",
  "How would you approach this task?",
].join("\n");
const WRAPPED = `\n\n<pasted_content id="43da">\n${PASTED_BODY}\n</pasted_content id="43da">\n`;

function pushStdout(line: string) {
  const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`));
  if (!cb) throw new Error("no claude-stream listener");
  act(() => {
    cb({ payload: { type: "stdout", line } });
  });
}

function userRecord(content: unknown) {
  return JSON.stringify({ type: "user", message: { role: "user", content } });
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

beforeEach(() => {
  h.listeners.clear();
});
afterEach(() => cleanup());

describe("T1779 — the <pasted_content> wrapper", () => {
  it("the parser reads the measured shape, repeated close-tag id and all", () => {
    const out = parsePastedContent(WRAPPED);
    expect(out.pastes).toEqual([PASTED_BODY]);
    expect(out.rest).toBe("");
  });

  it("the plain `</pasted_content>` close tag is read too", () => {
    const out = parsePastedContent(`before <pasted_content id="ab12">body</pasted_content> after`);
    expect(out.pastes).toEqual(["body"]);
    expect(out.rest).toBe("before  after");
  });

  it("text that merely mentions the tag is not unwrapped", () => {
    const out = parsePastedContent("the launcher strips <pasted_content id= wrappers");
    expect(out.pastes).toEqual([]);
  });

  it("the normaliser reduces the wrapped and the raw text to the SAME needle", () => {
    expect(normalizeUserEchoText(WRAPPED)).toBe(normalizeUserEchoText(PASTED_BODY));
    expect(normalizeUserEchoText(WRAPPED)).not.toContain("pasted_content");
  });

  it("THE REGRESSION: the composer's bubble and the wrapped transcript row are ONE bubble", async () => {
    await mount();
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", {
          detail: { sessionId: SESSION_ID, text: PASTED_BODY, attachmentPaths: [], msgId: "m1" },
        }),
      );
    });
    pushStdout(userRecord(WRAPPED));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(/pasted_content/)).toBeNull();
    // one bubble, and the paste is the maintainer's words in it (B85: never a folded block)
    expect(screen.queryAllByTestId("pasted-text-block")).toHaveLength(0);
    expect(screen.getAllByText(/How would you approach this task\?/)).toHaveLength(1);
  });

  it("a wrapped row with NO composer echo (a resumed pane) renders the text, never the tag", async () => {
    await mount();
    pushStdout(userRecord(WRAPPED));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(/pasted_content/)).toBeNull();
    expect(screen.queryAllByTestId("pasted-text-block")).toHaveLength(0);
    expect(screen.getByText(/How would you approach this task\?/)).toBeTruthy();
  });

  it("the words typed AROUND a pasted block still render as the maintainer's words", async () => {
    await mount();
    pushStdout(userRecord(`please read this\n<pasted_content id="99">${PASTED_BODY}</pasted_content id="99">`));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText(/please read this/)).toBeTruthy();
    expect(screen.getByText(/How would you approach this task\?/)).toBeTruthy();
    expect(screen.queryAllByTestId("pasted-text-block")).toHaveLength(0);
  });

  it("the REPLAY path agrees - one rule, two transports", () => {
    const out = transcriptToRenderedMessages([
      {
        role: "user",
        timestamp: "2026-09-20T07:07:49.863Z",
        blocks: [{ kind: "text", text: WRAPPED }],
      } as Parameters<typeof transcriptToRenderedMessages>[0][number],
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.contentBlocks).toEqual([{ type: "text", text: PASTED_BODY }]);
  });

  it("a SHORT wrapped block is plain text, not a chip", async () => {
    await mount();
    pushStdout(userRecord(`<pasted_content id="01">just one short line</pasted_content id="01">`));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryAllByTestId("pasted-text-block")).toHaveLength(0);
    expect(screen.getByText("just one short line")).toBeTruthy();
  });
});

// B15 (owner, 2026-09-29): "when I type a message it shows as Pasted text". Every composer send is
// a bracketed paste, so CC wraps his TYPED words too; only a paste the composer saw folds.
describe("B15 — typed words are a message, not a Pasted text block", () => {
  it("a wrapped body nobody pasted renders as plain text in ONE bubble (live)", async () => {
    await mount();
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", {
          detail: { sessionId: SESSION_ID, text: PASTED_BODY, attachmentPaths: [], msgId: "m1" },
        }),
      );
    });
    pushStdout(userRecord(WRAPPED));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(/pasted_content/)).toBeNull();
    expect(screen.queryAllByTestId("pasted-text-block")).toHaveLength(0);
    expect(screen.getAllByText(/How would you approach this task\?/)).toHaveLength(1);
  });

  it("the replay path agrees: typed words are a text block", () => {
    const out = transcriptToRenderedMessages([
      {
        role: "user",
        timestamp: "2026-09-29T10:37:00.000Z",
        blocks: [{ kind: "text", text: WRAPPED }],
      } as Parameters<typeof transcriptToRenderedMessages>[0][number],
    ]);
    expect(out[0]!.contentBlocks).toEqual([{ type: "text", text: PASTED_BODY }]);
  });

  it("B85: a page-long body is text too - a paste never folds", () => {
    const page = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a log`).join("\n");
    const out = transcriptToRenderedMessages([
      {
        role: "user",
        timestamp: "2026-09-29T10:37:00.000Z",
        blocks: [{ kind: "text", text: `<pasted_content id="7">${page}</pasted_content id="7">` }],
      } as Parameters<typeof transcriptToRenderedMessages>[0][number],
    ]);
    expect(out[0]!.contentBlocks).toEqual([{ type: "text", text: page }]);
  });
});

// B85 (owner report 2026-10-07): a dictated message he PASTED - one line, ~1 300 chars - showed as
// "Pasted text · 1 line". Owner decision 2026-10-09: a paste never folds.
describe("B85 - a pasted message reads as his message", () => {
  const DICTATION = Array.from({ length: 14 }, (_, i) => `sentence ${i + 1} of a long dictated question about memory use in the browser.`).join(" ");

  it("a one-line paste of ~1 300 chars is one text bubble, live, with the composer's echo", async () => {
    expect(DICTATION.length).toBeGreaterThan(1000);
    await mount();
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", {
          detail: { sessionId: SESSION_ID, text: DICTATION, attachmentPaths: [], msgId: "m1" },
        }),
      );
    });
    pushStdout(userRecord(`<pasted_content id="5c">\n${DICTATION}\n</pasted_content id="5c">\n`));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryAllByTestId("pasted-text-block")).toHaveLength(0);
    expect(screen.queryByText(/Pasted text/)).toBeNull();
    expect(screen.getAllByText(/sentence 14 of a long dictated question/)).toHaveLength(1);
  });

  it("the replay path gives the same text block", () => {
    const out = transcriptToRenderedMessages([
      {
        role: "user",
        timestamp: "2026-10-07T08:45:00.000Z",
        blocks: [{ kind: "text", text: `<pasted_content id="5c">${DICTATION}</pasted_content id="5c">` }],
      } as Parameters<typeof transcriptToRenderedMessages>[0][number],
    ]);
    expect(out[0]!.contentBlocks).toEqual([{ type: "text", text: DICTATION }]);
  });
});
