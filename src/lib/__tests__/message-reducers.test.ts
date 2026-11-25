import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  upsertPartialMessage,
  mergeBlocks,
  finalizeAssistantMessage,
  attachToolResult,
  attachSkillBody,
  transcriptToRenderedMessages,
  mergeConsecutiveSameRole,
  splitLiveOverflow,
  isLocalUserEcho,
  normalizeUserEchoText,
} from "../message-reducers";
import { isImageDimsNote } from "../image-record";
import type { RenderedMessage, RenderedBlock } from "../claude-session";
import type { TranscriptBlock, TranscriptMessage } from "../tauri";

// These reducers log diagnostics via console.* (relied on by the dogfood loop).
// Silence them in tests for clean output.
beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function tb(partial: Partial<TranscriptBlock> & { kind: string }): TranscriptBlock {
  return {
    kind: partial.kind,
    text: partial.text ?? null,
    tool_use_id: partial.tool_use_id ?? null,
    tool_name: partial.tool_name ?? null,
    tool_input: partial.tool_input ?? null,
    tool_result_content: partial.tool_result_content ?? null,
    is_error: partial.is_error ?? null,
  };
}
function tm(role: string, blocks: TranscriptBlock[], timestamp: string | null = null): TranscriptMessage {
  return { role, blocks, timestamp };
}

describe("upsertPartialMessage", () => {
  it("creates a new unfinalized assistant message", () => {
    const out = upsertPartialMessage([], "m1", "hel");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: "m1", role: "assistant", finalized: false });
    expect(out[0]!.contentBlocks).toEqual([{ type: "text", text: "hel" }]);
  });

  it("replaces contentBlocks of existing message (streaming growth)", () => {
    const prev = upsertPartialMessage([], "m1", "hel");
    const out = upsertPartialMessage(prev, "m1", "hello");
    expect(out).toHaveLength(1);
    expect(out[0]!.contentBlocks).toEqual([{ type: "text", text: "hello" }]);
  });
});

describe("mergeBlocks", () => {
  it("dedups tool_use by id, preserving array position", () => {
    const existing: RenderedBlock[] = [
      { type: "tool_use", toolUseId: "t1", toolName: "Bash", input: { command: "old" } },
      { type: "text", text: "between" },
    ];
    const incoming: RenderedBlock[] = [
      { type: "tool_use", toolUseId: "t1", toolName: "Bash", input: { command: "new" } },
    ];
    const out = mergeBlocks(existing, incoming);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ type: "tool_use", toolUseId: "t1", input: { command: "new" } });
  });

  it("preserves an already-attached result when a tool_use block is replaced", () => {
    const existing: RenderedBlock[] = [
      { type: "tool_use", toolUseId: "t1", toolName: "Bash", input: {}, result: { content: "done", isError: false } },
    ];
    const incoming: RenderedBlock[] = [
      { type: "tool_use", toolUseId: "t1", toolName: "Bash", input: { command: "x" } },
    ];
    const out = mergeBlocks(existing, incoming) as Array<Extract<RenderedBlock, { type: "tool_use" }>>;
    expect(out[0]!.result).toEqual({ content: "done", isError: false });
  });

  it("does NOT lose tool_use blocks when many arrive (session 119 regression guard)", () => {
    let blocks: RenderedBlock[] = [];
    for (let i = 0; i < 22; i++) {
      blocks = mergeBlocks(blocks, [{ type: "tool_use", toolUseId: `t${i}`, toolName: "Read", input: {} }]);
    }
    expect(blocks.filter((b) => b.type === "tool_use")).toHaveLength(22);
  });

  it("replaces trailing text on incremental growth, appends otherwise", () => {
    let blocks: RenderedBlock[] = [{ type: "text", text: "hel" }];
    blocks = mergeBlocks(blocks, [{ type: "text", text: "hello" }]); // growth → replace
    expect(blocks).toEqual([{ type: "text", text: "hello" }]);
    blocks = mergeBlocks(blocks, [{ type: "text", text: "world" }]); // not a prefix → append
    expect(blocks).toHaveLength(2);
  });
});

describe("finalizeAssistantMessage", () => {
  const evt = (id: string, content: any[]) => ({ type: "assistant" as const, message: { id, content } });

  it("maps content blocks (text/tool_use/thinking) and marks finalized", () => {
    const out = finalizeAssistantMessage([], evt("m1", [
      { type: "text", text: "hi" },
      { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
      { type: "thinking", thinking: "hmm" },
    ]));
    expect(out).toHaveLength(1);
    expect(out[0]!.finalized).toBe(true);
    expect(out[0]!.contentBlocks.map((b) => b.type)).toEqual(["text", "tool_use", "thinking"]);
  });

  it("merges into an existing partial message with same id", () => {
    const partial = upsertPartialMessage([], "m1", "streaming…");
    const out = finalizeAssistantMessage(partial, evt("m1", [
      { type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.md" } },
    ]));
    expect(out).toHaveLength(1);
    expect(out[0]!.finalized).toBe(true);
    // text from partial + tool_use from finalize
    expect(out[0]!.contentBlocks.some((b) => b.type === "tool_use")).toBe(true);
  });

  it("drops dangling unfinalized assistant messages with a different id", () => {
    const dangling = upsertPartialMessage([], "old", "lost stream");
    const out = finalizeAssistantMessage(dangling, evt("new", [{ type: "text", text: "final" }]));
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe("new");
  });

  it("labels unknown block types loudly + keeps raw JSON inspectable (defensive, T607 #5)", () => {
    const out = finalizeAssistantMessage([], evt("m1", [{ type: "weird", foo: 1 }]));
    const block = out[0]!.contentBlocks[0]!;
    expect(block.type).toBe("text");
    const text = (block as Extract<RenderedBlock, { type: "text" }>).text;
    expect(text).toContain("Unknown block type"); // labeled as protocol drift, not a bare blob
    expect(text).toContain("weird"); // the unknown type surfaced
    expect(text).toContain("\"foo\": 1"); // raw block stays inspectable
  });

  // B516 (reports 2026-11-16; record shapes from a 2.1.326 transcript): the advisor server tool.
  it("draws the advisor's call and its redacted answer as two system rows", () => {
    const out = finalizeAssistantMessage([], evt("m1", [
      { type: "server_tool_use", id: "srvtoolu_mock", name: "advisor", input: {} },
      { type: "advisor_tool_result", tool_use_id: "srvtoolu_mock", content: { type: "advisor_redacted_result", encrypted_content: "mock" } },
    ]));
    expect(out[0]!.contentBlocks).toEqual([
      { type: "system", text: "Asked the advisor" },
      { type: "system", text: "The advisor answered Claude (the answer goes to Claude only)" },
    ]);
  });
});

describe("attachToolResult", () => {
  it("attaches a result to the matching tool_use block across messages", () => {
    const prev: RenderedMessage[] = [
      { id: "m1", role: "assistant", timestamp: 1, finalized: true, contentBlocks: [
        { type: "tool_use", toolUseId: "t1", toolName: "Bash", input: {} },
      ] },
    ];
    const out = attachToolResult(prev, "t1", { content: "ok", isError: false });
    const block = out[0]!.contentBlocks[0] as Extract<RenderedBlock, { type: "tool_use" }>;
    expect(block.result).toEqual({ content: "ok", isError: false });
  });

  it("is a no-op (returns mapped copy) when no tool_use matches", () => {
    const prev: RenderedMessage[] = [
      { id: "m1", role: "assistant", timestamp: 1, finalized: true, contentBlocks: [{ type: "text", text: "x" }] },
    ];
    const out = attachToolResult(prev, "missing", { content: "y", isError: false });
    expect(out[0]!.contentBlocks).toEqual([{ type: "text", text: "x" }]);
  });

  it("preserves referential identity of non-matching messages (React.memo stability)", () => {
    // Regression: the old version rebuilt a fresh object for EVERY message on every
    // tool_result, breaking memo across the whole history on long sessions.
    const prev: RenderedMessage[] = [
      { id: "m1", role: "assistant", timestamp: 1, finalized: true, contentBlocks: [{ type: "text", text: "a" }] },
      { id: "m2", role: "assistant", timestamp: 2, finalized: true, contentBlocks: [
        { type: "tool_use", toolUseId: "t1", toolName: "Bash", input: {} },
      ] },
      { id: "m3", role: "assistant", timestamp: 3, finalized: true, contentBlocks: [{ type: "text", text: "c" }] },
    ];
    const out = attachToolResult(prev, "t1", { content: "ok", isError: false });
    expect(out[0]).toBe(prev[0]); // unchanged → same reference
    expect(out[1]).not.toBe(prev[1]); // matched → rebuilt
    expect(out[2]).toBe(prev[2]); // after the match → still same reference (short-circuit)
    const block = out[1]!.contentBlocks[0] as Extract<RenderedBlock, { type: "tool_use" }>;
    expect(block.result).toEqual({ content: "ok", isError: false });
  });
});

describe("attachSkillBody", () => {
  it("attaches skillBody to the matching Skill tool_use block", () => {
    const prev: RenderedMessage[] = [
      { id: "m1", role: "assistant", timestamp: 1, finalized: true, contentBlocks: [
        { type: "tool_use", toolUseId: "t1", toolName: "Skill", input: { skill: "x" } },
      ] },
    ];
    const out = attachSkillBody(prev, "t1", "BODY");
    const block = out[0]!.contentBlocks[0] as Extract<RenderedBlock, { type: "tool_use" }>;
    expect(block.skillBody).toBe("BODY");
  });

  it("preserves referential identity of non-matching messages (React.memo stability)", () => {
    const prev: RenderedMessage[] = [
      { id: "m1", role: "assistant", timestamp: 1, finalized: true, contentBlocks: [
        { type: "text", text: "hi" },
      ] },
      { id: "m2", role: "assistant", timestamp: 2, finalized: true, contentBlocks: [
        { type: "tool_use", toolUseId: "t1", toolName: "Skill", input: { skill: "x" } },
      ] },
    ];
    const out = attachSkillBody(prev, "t1", "BODY");
    expect(out[0]).toBe(prev[0]); // unchanged → same reference (memo-stable)
    expect(out[1]).not.toBe(prev[1]); // matched → rebuilt
  });

  it("returns all original references when no block matches", () => {
    const prev: RenderedMessage[] = [
      { id: "m1", role: "assistant", timestamp: 1, finalized: true, contentBlocks: [
        { type: "tool_use", toolUseId: "t1", toolName: "Skill", input: { skill: "x" } },
      ] },
    ];
    const out = attachSkillBody(prev, "missing", "BODY");
    expect(out[0]).toBe(prev[0]);
  });
});

describe("transcriptToRenderedMessages", () => {
  it("maps text/thinking/tool_use and attaches tool_result to prior tool_use", () => {
    const transcript = [
      tm("assistant", [
        tb({ kind: "text", text: "doing it" }),
        tb({ kind: "tool_use", tool_use_id: "t1", tool_name: "Bash", tool_input: { command: "ls" } }),
      ], "2026-05-23T10:00:00Z"),
      tm("user", [
        tb({ kind: "tool_result", tool_use_id: "t1", tool_result_content: "file.txt", is_error: false }),
      ], "2026-05-23T10:00:01Z"),
    ];
    const out = transcriptToRenderedMessages(transcript);
    // user-only-tool_result message is skipped → just the assistant message remains
    expect(out).toHaveLength(1);
    const toolBlock = out[0]!.contentBlocks.find((b) => b.type === "tool_use") as Extract<RenderedBlock, { type: "tool_use" }>;
    expect(toolBlock.result).toMatchObject({ content: "file.txt", isError: false });
  });

  it("keeps user messages that have real text (not only tool_result)", () => {
    const out = transcriptToRenderedMessages([
      tm("user", [tb({ kind: "text", text: "hello" })], "2026-05-23T10:00:00Z"),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.role).toBe("user");
  });

  it("skips messages that render to zero blocks", () => {
    const out = transcriptToRenderedMessages([
      tm("assistant", [tb({ kind: "tool_result", tool_use_id: "x", tool_result_content: "orphan" })]),
    ]);
    expect(out).toHaveLength(0);
  });

  // s811 (user-caught): a `<task-notification>` replayed after resume rendered as the operator's
  // own blue bubble. The replay must label non-human user turns like the live path (s797).
  it("labels a task-notification user turn instead of rendering it as the operator's voice", () => {
    const out = transcriptToRenderedMessages([
      { ...tm("user", [tb({ kind: "text", text: "<task-notification>…</task-notification>" })], "2026-05-23T10:00:00Z"), origin_kind: "task-notification" },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.originLabel).toBe("notification");
  });

  it("labels an isMeta (injected-context) user turn", () => {
    const out = transcriptToRenderedMessages([
      { ...tm("user", [tb({ kind: "text", text: "skill body" })], "2026-05-23T10:00:00Z"), is_meta: true },
    ]);
    expect(out[0]!.originLabel).toBe("injected context");
  });

  it("leaves an UNMARKED user turn unlabeled (old transcripts predate the markers)", () => {
    const out = transcriptToRenderedMessages([
      tm("user", [tb({ kind: "text", text: "an ordinary message" })], "2026-05-23T10:00:00Z"),
    ]);
    expect(out[0]!.originLabel).toBeUndefined();
  });
});

describe("mergeConsecutiveSameRole", () => {
  const m = (id: string, role: RenderedMessage["role"], ts: number, text: string): RenderedMessage => ({
    id, role, timestamp: ts, finalized: true, contentBlocks: [{ type: "text", text }],
  });

  it("merges consecutive same-role messages within 5 minutes", () => {
    const out = mergeConsecutiveSameRole([
      m("a", "assistant", 1000, "one"),
      m("b", "assistant", 2000, "two"),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.contentBlocks).toHaveLength(2);
  });

  it("does NOT merge across roles or beyond the 5-minute window", () => {
    const SIX_MIN = 6 * 60 * 1000;
    expect(mergeConsecutiveSameRole([
      m("a", "assistant", 0, "one"),
      m("b", "user", 1, "two"),
    ])).toHaveLength(2);
    expect(mergeConsecutiveSameRole([
      m("a", "assistant", 0, "one"),
      m("b", "assistant", SIX_MIN, "two"),
    ])).toHaveLength(2);
  });

  it("does NOT merge user turns of different ORIGIN (s811: notification must not enter the operator's voice)", () => {
    const out = mergeConsecutiveSameRole([
      m("a", "user", 1000, "typed by him"),
      { ...m("b", "user", 2000, "<task-notification>…"), originLabel: "notification" },
    ]);
    expect(out).toHaveLength(2);
  });
});

// ---- merged from the duplicate flat copy (s702, #30) -------------------------------------------
// Helpers carried over with the tests (the two files built their fixtures differently — porting the
// assertions without their fixtures is how a "merge" quietly changes what is being asserted).
const mrText = (t: string): RenderedBlock => ({ type: "text", text: t });
const msg = (m: Partial<RenderedMessage>): RenderedMessage => ({
  id: "m1",
  role: "assistant",
  contentBlocks: [],
  timestamp: 1000,
  finalized: false,
  ...m,
});
const text = mrText;

// The two files covered the same ground under different names, EXCEPT for these: the D-223 merge
// rule (user-ratified) and the live-overflow hysteresis. Deleting the file to resolve the duplicate
// would have deleted the only tests of a rule the user personally decided.

describe("mergeConsecutiveSameRole — D-223 adjacent-distance window", () => {
  // D-223 (user-ratified 2026-07-10, "Licz od sasiada"): the window is ADJACENT-distance — each
  // message merges when it is ≤5 min from the PREVIOUSLY APPENDED message, not from the group's
  // first. A long same-role turn with small gaps renders as ONE message (measured pre-fix: a
  // 30-min turn = 6 rendered messages instead of 1). History: s608 pinned the old from-first
  // behaviour as [current behaviour]; D-223 flipped it deliberately.
  it("merges a long same-role run when each adjacent gap fits the window (D-223)", () => {
    const a = msg({ id: "a", role: "assistant", contentBlocks: [text("a")], timestamp: 0 });
    const b = msg({ id: "b", role: "assistant", contentBlocks: [text("b")], timestamp: 4 * 60_000 });
    const c = msg({ id: "c", role: "assistant", contentBlocks: [text("c")], timestamp: 8 * 60_000 });
    const out = mergeConsecutiveSameRole([a, b, c]);
    expect(out).toHaveLength(1); // adjacent gaps 4 min each — one rendered turn
    expect(out[0].timestamp).toBe(0); // group keeps the FIRST message's timestamp for display
  });
  it("still splits when a real adjacent gap exceeds the window (D-223)", () => {
    const a = msg({ id: "a", role: "assistant", contentBlocks: [text("a")], timestamp: 0 });
    const b = msg({ id: "b", role: "assistant", contentBlocks: [text("b")], timestamp: 4 * 60_000 });
    const c = msg({ id: "c", role: "assistant", contentBlocks: [text("c")], timestamp: 16 * 60_000 });
    const out = mergeConsecutiveSameRole([a, b, c]);
    expect(out).toHaveLength(2); // [a+b], [c] — 12-min real pause still divides
  });
});

// T1368 F3 (s668): live-stream eviction decision.
describe("splitLiveOverflow", () => {
  const mk = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `m-${i}`, role: "assistant", contentBlocks: [] })) as never[];

  it("returns null below cap+slack (hysteresis)", () => {
    expect(splitLiveOverflow(mk(300), 300, 50)).toBeNull();
    expect(splitLiveOverflow(mk(350), 300, 50)).toBeNull();
  });

  it("splits into overflow (oldest) + recent (cap) once crossed", () => {
    const split = splitLiveOverflow(mk(351), 300, 50);
    expect(split).not.toBeNull();
    expect(split!.overflow.length).toBe(51);
    expect(split!.recent.length).toBe(300);
    expect((split!.overflow[0] as { id: string }).id).toBe("m-0");
    expect((split!.recent[0] as { id: string }).id).toBe("m-51");
    expect((split!.recent[299] as { id: string }).id).toBe("m-350");
  });
});

// s827 — the operator's prompt must render ONCE. The composer's optimistic bubble
// (`user-local-…`) and Claude Code's own transcript row carry the same text; the transcript rows
// used to be dropped (string `content`), so normalizing them for `!` bash mode revealed the
// duplicate on a live pane.
describe("isLocalUserEcho", () => {
  const local = (text: string): RenderedMessage => ({
    id: `user-local-${text}`,
    role: "user",
    contentBlocks: [{ type: "text", text }],
    timestamp: 1,
    finalized: true,
  });
  const fromTranscript = (text: string): RenderedMessage => ({
    id: `user-${text}`,
    role: "user",
    contentBlocks: [{ type: "text", text }],
    timestamp: 1,
    finalized: true,
  });

  it("claims the echo of a bubble the composer already painted (whitespace-insensitive)", () => {
    expect(isLocalUserEcho([local("Reply about blue.")], "  Reply about blue.  ")).toBe(true);
  });

  it("lets a transcript row through when no local bubble carries it", () => {
    expect(isLocalUserEcho([fromTranscript("Reply about blue.")], "Reply about blue.")).toBe(false);
    expect(isLocalUserEcho([], "Reply about blue.")).toBe(false);
    expect(isLocalUserEcho([local("Reply about blue.")], "Reply about red.")).toBe(false);
  });

  it("only looks at the recent window, so a genuine repeat later still renders", () => {
    const older = [local("same"), ...Array.from({ length: 6 }, (_, i) => fromTranscript(`filler ${i}`))];
    expect(isLocalUserEcho(older, "same")).toBe(false);
  });

  // s835 (owner, live): a message with a PASTED IMAGE rendered twice. The two sides never matched
  // char-for-char, because Claude Code rewrites the saved temp path into its own `[Image #N]`
  // marker. Both shapes below are verbatim from his screen.
  describe("a message that carried a pasted image", () => {
    const typed = "I also fired up that raw debug terminal - ...";
    const localText = `${typed}\n/var/folders/r1/1d6fg4ks3nx6vpgyw5_k7kgc0000gn/T/claude-launcher-images/clipboard-1789373328468.png`;
    const transcriptText = `[Image #2]${typed}`;

    it("is recognised as the echo of the composer's own bubble", () => {
      expect(isLocalUserEcho([local(localText)], transcriptText)).toBe(true);
    });

    it("but a DIFFERENT prompt with an image is still a new message", () => {
      expect(isLocalUserEcho([local(localText)], "[Image #2]something else entirely")).toBe(false);
    });

    it("survives several attachments and a Windows path", () => {
      const many = `look at these\nC:\\Temp\\claude-launcher-images\\clipboard-1.png C:\\Temp\\claude-launcher-images\\clipboard-2.png`;
      expect(isLocalUserEcho([local(many)], "[Image #1][Image #2]look at these")).toBe(true);
    });

    it("an attachment-only message (no typed text) is not matched by an empty needle", () => {
      // Normalizing both sides to "" must not make every row an echo of it.
      expect(isLocalUserEcho([local("/tmp/a.png")], "[Image #1]")).toBe(false);
    });
  });
});

// T1785 (s847) — THE CAPTION-LESS IMAGE ON THE REPLAY PATH.
//
// The live half is pinned in `components/__tests__/EchoImage.s847.test.tsx` (one bubble, one
// thumbnail when CC echoes a wordless picture). This is the other transport: a resumed session
// re-reads the same message from the transcript, where the launcher's attachment is the measured
// `[Image: source: <path>]` row (T1746 item 9). A bare screenshot has nothing else in it, so the
// row must become the picture itself — one bubble, one image, and no words invented around it.
describe("a caption-less image on the replay path (T1785)", () => {
  it("one bubble, one picture, no text", () => {
    const out = transcriptToRenderedMessages([
      {
        role: "user",
        timestamp: "2026-09-13T10:00:00Z",
        blocks: [{ kind: "text", text: "[Image: source: /tmp/clipboard-1789886093292.png]" }],
      },
    ] as never);
    expect(out).toHaveLength(1);
    expect(out[0]!.role).toBe("user");
    expect(out[0]!.contentBlocks).toHaveLength(1);
    expect(out[0]!.contentBlocks[0]).toMatchObject({
      type: "image",
      path: "/tmp/clipboard-1789886093292.png",
    });
  });

  it("the raw path is never printed as words next to it", () => {
    const out = transcriptToRenderedMessages([
      {
        role: "user",
        timestamp: "2026-09-13T10:00:00Z",
        blocks: [{ kind: "text", text: "[Image: source: /tmp/clipboard-1789886093292.png]" }],
      },
    ] as never);
    const texts = out[0]!.contentBlocks.filter((b) => b.type === "text");
    expect(texts).toEqual([]);
  });
});

// s835 (owner, live) — a MID-TURN message rendered twice.
//
// MEASURED on this session's jsonl: Claude Code writes such a message TWICE — line N is
// `{"type":"queue-operation","operation":"enqueue","content":"<text>"}` and line N+2 is
// `{"type":"user","message":{"content":"<identical text>"}}` (lines 654 and 656, both 3632 chars).
// The launcher paints the enqueue as a `queued-…` bubble tagged "sent mid-turn" and then painted
// the user row again, because the echo check only matched ids starting `user-local-`.
describe("isLocalUserEcho — the mid-turn pair", () => {
  const queued = (text: string): RenderedMessage => ({
    id: `queued-1789373328468-ab12`,
    role: "user",
    contentBlocks: [{ type: "text", text }],
    timestamp: 1,
    finalized: true,
    originLabel: "sent mid-turn",
  });

  it("claims the user row that repeats a bubble already painted from the enqueue", () => {
    const text = "FIX 7 added to your batch (owner request, s835, same commit contract)…";
    expect(isLocalUserEcho([queued(text)], text)).toBe(true);
  });

  it("a task-notification pair is deduped the same way (the report card is built once)", () => {
    const notification =
      "<task-notification><task-id>a71e2a154c1447f21</task-id>" +
      "<tool-use-id>toolu_018J</tool-use-id><status>completed</status></task-notification>";
    expect(isLocalUserEcho([queued(notification)], notification)).toBe(true);
  });

  it("a different mid-turn message is not swallowed by the previous one", () => {
    expect(isLocalUserEcho([queued("first message")], "second message")).toBe(false);
  });

  it("a genuine repeat later in the conversation still renders", () => {
    const older = [
      queued("same text"),
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `user-${i}`,
        role: "user" as const,
        contentBlocks: [{ type: "text" as const, text: `filler ${i}` }],
        timestamp: 1,
        finalized: true,
      })),
    ];
    expect(isLocalUserEcho(older, "same text")).toBe(false);
  });
});

// s835 — the normalizer the echo test leans on, on its own.
describe("normalizeUserEchoText", () => {
  it("drops attachment-path lines and image markers, keeps the typed words", () => {
    expect(normalizeUserEchoText("hello there\n/tmp/x/clipboard-1.png")).toBe("hello there");
    expect(normalizeUserEchoText("[Image #3]hello there")).toBe("hello there");
  });

  it("keeps a path the operator TYPED inside a sentence — only whole path lines go", () => {
    const t = "please read /etc/hosts.png and tell me";
    expect(normalizeUserEchoText(t)).toBe(t);
  });

  it("drops a path it does not recognise by extension when the store knows it", () => {
    const odd = "/var/folders/zz/clipboard-1.weirdext";
    expect(normalizeUserEchoText(`hi\n${odd}`, [odd])).toBe("hi");
    // ...and keeps it when nothing says it was an attachment.
    expect(normalizeUserEchoText(`hi\n${odd}`)).toBe(`hi ${odd}`);
  });
});

// T1751 item 6 (s832) - the image-dimension note. MEASURED shape (3 occurrences in a real CC
// 2.1.270 transcript on this machine): an `isMeta` user row whose entire content is the string
// below, written right after a tool_result that carried the image. It rendered as an "injected
// context" box under every screenshot the operator pasted.
describe("CC's image-dimension note is machinery, not conversation (T1751 item 6)", () => {
  const NOTE =
    "[Image: original 2880x1800, displayed at 2000x1250. Multiply coordinates by 1.44 to map to original image.]";

  it("recognises the measured shape", () => {
    expect(isImageDimsNote(NOTE)).toBe(true);
    // the unicode multiplication sign, which CC also emits
    expect(isImageDimsNote("[Image: original 100\u00d750, displayed at 50\u00d725.]")).toBe(true);
  });

  it("does NOT swallow a message that merely mentions it (negative plant)", () => {
    expect(isImageDimsNote("the row said [Image: original 2880x1800, displayed at 2000x1250.]")).toBe(false);
    expect(isImageDimsNote("[Image: source: /tmp/a.png]")).toBe(false);
    expect(isImageDimsNote("here is an image")).toBe(false);
    expect(isImageDimsNote("")).toBe(false);
  });

  it("the replay path drops the row entirely instead of drawing a box", () => {
    const out = transcriptToRenderedMessages([
      { role: "user", timestamp: "2026-09-13T10:00:00Z", is_meta: true, blocks: [{ kind: "text", text: NOTE }] },
      { role: "assistant", timestamp: "2026-09-13T10:00:01Z", blocks: [{ kind: "text", text: "I see it." }] },
    ] as never);
    expect(out.map((m) => m.role)).toEqual(["assistant"]);
  });

  it("and keeps a user message that only CONTAINS the bracket text", () => {
    const out = transcriptToRenderedMessages([
      { role: "user", timestamp: "2026-09-13T10:00:00Z", blocks: [{ kind: "text", text: `look: ${NOTE}` }] },
    ] as never);
    expect(out).toHaveLength(1);
  });
});
