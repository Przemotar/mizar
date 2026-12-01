// @vitest-environment jsdom
//
// B710: Claude Code records a conversation rewind only with the next message; until then a re-read
// of the transcript showed the rewound turns. A successful conversation rewind notes the rewound
// message for the reader (`note_rewind`); a code-only rewind does not (the conversation stays).
import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
vi.mock("@/lib/rewind", async (orig) => ({
  ...(await orig<typeof import("@/lib/rewind")>()),
  driveRewind: vi.fn(async () => ({ ok: true, back: "second" })),
}));
vi.mock("@/lib/subagent-direct", () => ({ withSessionDrive: (_id: string, f: () => Promise<unknown>) => f() }));

import { runRewind } from "@/lib/rewind-run";

const io = { read: () => ({ lines: ["❯ "], dimRows: [] }), keys: vi.fn(), command: vi.fn(), wait: vi.fn() } as never;
const target = { words: "second", sameAfter: 0 } as never;

beforeEach(() => invoke.mockClear());

describe("B710: a rewind noted until Claude Code records it", () => {
  it("a conversation rewind notes the message it rewound to", async () => {
    await runRewind("sess-1", "m-2", target, "conversation", io);
    expect(invoke).toHaveBeenCalledWith("note_rewind", { sessionUuid: "sess-1", words: "second", sameAfter: 0 });
  });

  it("so does Both", async () => {
    await runRewind("sess-1", "m-2", target, "both", io);
    expect(invoke).toHaveBeenCalledWith("note_rewind", expect.objectContaining({ sessionUuid: "sess-1" }));
  });

  it("a code-only rewind keeps the conversation and notes nothing", async () => {
    await runRewind("sess-1", "m-2", target, "code", io);
    expect(invoke).not.toHaveBeenCalled();
  });
});
