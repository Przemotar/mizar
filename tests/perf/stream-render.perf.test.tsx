// @vitest-environment jsdom
//
// s839 — launcher render-cost harness (owner: "all of this should stay snappy even with 4 sessions open";
// two sessions were already unusable with "File diffs: Expanded" ON, and turning diffs OFF is what
// made it usable). Iron Law of perf work: measure before optimising.
//
// WHAT THIS MEASURES, and why this shape.
// The stream is ALREADY windowed (react-virtuoso, Messages.tsx) with
// `increaseViewportBy={{top:3000,bottom:2000}}` — so ~5000px of units stay mounted per pane, times
// four panes. jsdom has no layout, so a virtualized mount measures nothing; what windowing
// MULTIPLIES is the cost of one mounted unit, and that is what is measured here, on the owner's own
// transcript, over the non-virtualized path.
//
// (B264: the classic Bash widget and its BareEditDiffs are gone; the git IPC count below stays as a
// guard that no mounted row asks git again.) The owner's session that day ran 168 Bash calls against
// 4 Write calls, so the diff cards in it came from the BASH path, which read the written paths and asked git
// for each one (`git_file_diff`, a Tauri IPC → a git subprocess). That IPC is mocked here (there is
// no Tauri in vitest) and COUNTED — the count is the headline number, because it is work the pane
// does per mounted row whether or not the row is on screen.
//
// Run: LC_PERF=1 pnpm vitest --run tests/perf/stream-render.perf.test.tsx
// Skipped unless LC_PERF=1 so it never slows the normal suite.

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { appendFileSync } from "node:fs";
import * as React from "react";

/** One realistic unified diff — 40 changed lines across two hunks, the shape git returns. */
function fakeUnifiedDiff(path: string): string {
  const hunk = (start: number) =>
    `@@ -${start},20 +${start},20 @@\n` +
    Array.from({ length: 20 }, (_, i) =>
      i % 3 === 0 ? `-old line ${start + i} of ${path}` : `+new line ${start + i} of ${path}`,
    ).join("\n");
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${hunk(1)}\n${hunk(90)}\n`;
}

let gitCalls = 0;
vi.mock("@/lib/tauri", async (orig) => {
  const actual = await orig<typeof import("@/lib/tauri")>();
  return {
    ...actual,
    gitFileDiff: async (_cwd: string, path: string) => {
      gitCalls += 1;
      return { diff: fakeUnifiedDiff(path), source: "HEAD", reason: null, truncated: false };
    },
  };
});

import { Messages } from "@/components/claude/Messages";
import { transcriptToRenderedMessages } from "@/lib/message-reducers";
import { loadTranscript, OWNER_TRANSCRIPT } from "./transcript-fixture";

const ENABLED = process.env.LC_PERF === "1";
const TAIL = process.env.LC_PERF_TAIL ? Number(process.env.LC_PERF_TAIL) : undefined;
const REPORT = process.env.LC_PERF_OUT ?? "/tmp/lc-perf.txt";
const CWD = "/repo/projects/alpha";

type Msgs = ReturnType<typeof transcriptToRenderedMessages>;

async function measure(label: string, messages: Msgs) {
  gitCalls = 0;
  const t0 = performance.now();
  const view = render(<Messages messages={messages} cwd={CWD} />);
  const mountMs = performance.now() - t0;
  // Let the git answers land and their diffs render.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  const root = view.container;
  const out = {
    label,
    units: messages.length,
    nodes: root.querySelectorAll("*").length,
    diffCards: root.querySelectorAll('[data-testid="diff-view"]').length,
    deferred: root.querySelectorAll('[data-testid="diff-deferred"]').length,
    diffLines: root.querySelectorAll("tr").length,
    gitIpcCalls: gitCalls,
    mountMs: Math.round(mountMs),
    rerenderMs: 0,
  };
  // The pane re-renders on a one-second clock; the list must not redo the diffs.
  const t1 = performance.now();
  await act(async () => {
    view.rerender(<Messages messages={messages} cwd={CWD} />);
  });
  out.rerenderMs = Math.round(performance.now() - t1);
  appendFileSync(REPORT, "[lc-perf] " + JSON.stringify(out) + "\n");
  cleanup();
  return out;
}

describe.skipIf(!ENABLED)("stream render cost (owner transcript)", () => {
  let messages: Msgs;

  beforeAll(() => {
    messages = transcriptToRenderedMessages(loadTranscript(OWNER_TRANSCRIPT, TAIL));
  });

  beforeEach(() => {
    // Offscreen by default: an IntersectionObserver that never reports a visible entry is exactly
    // what a row 4000px below the viewport sees. A deferred card must stay a placeholder here.
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
    );
  });

  // B168 froze the diff display: diffs start collapsed like every row, a click opens them. The
  // "File diffs: Expanded" switch this case once measured ON against OFF is gone, so there is one
  // configuration to measure.
  it("measures the stream as the app draws it (diffs collapsed, B168)", async () => {
    expect(messages.length).toBeGreaterThan(0);
    const out = await measure("diffs-collapsed", messages);
    expect(out.nodes).toBeGreaterThan(0);
  });
});
