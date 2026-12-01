// B626 (T3 plan K8): a scenario recording, replayed. One JSONL file per scenario (docs/scenarios/README.md):
// a header with its provenance, then events on ONE clock (`t`, ms from the scenario's start): Claude
// Code's PTY bytes, its transcript lines, its status-line JSON, his sends and stops, and the checks.
// The bytes go through the same terminal emulator the pane runs (@xterm/headless), the transcript
// through the pane's own handler (handleStreamEvent) and its turn owner (the session machine), and the
// checks ask what the pane would DO - mirror a reply or not, call a turn over, press Enter on a stranded
// send - never what a screen looks like. The clock is the scenario's (fake timers), never the wall.

import { readFileSync } from "node:fs";
import { vi } from "vitest";
import headless from "@xterm/headless";
import type { RenderedMessage } from "@/lib/claude-session";
import { handleStreamEvent } from "@/components/stream-view/handle-stream-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import { turnSignal } from "@/components/stream-view/pane-machine";
import { liveReplyFacts, liveReplyShown } from "@/components/stream-view/live-reply-verdict";
import { extractLiveReplyAcross, type ReplyAnchor } from "@/lib/pty-reply";
import { composerContent, extractStatusFromLines, type PtyStatus } from "@/lib/pty-activity";
import { statusBeatKey, statusPublishChanged } from "@/lib/pty-status-key";
import { findScreenTurnDone } from "@/lib/screen-turn-done";
import { readScreenRows, rowsAbove } from "@/lib/screen-read";
import type { ScreenCell, ScreenSource } from "@/lib/screen-buffer";
import { ledgerHas, messageText, strandedNeedsEnter, strandedQueuedIndex } from "@/lib/mid-turn-queue";
import { withTurnOwner } from "./turn-owner";

export interface ScenarioHeader {
  scenario: string;
  /** the backlog lines it guards */
  for: string[];
  provenance: {
    /** the Claude Code version it was captured on (or that the source measured) */
    cc: string;
    /** captured = recorded from a real session; ported = a measured screen / record from a report or
     *  an earlier test, re-encoded; derived = built from a measured shape to reach a timing */
    kind: "captured" | "ported" | "derived";
    source: string;
    note?: string;
  };
  cols: number;
  rows: number;
}

export interface Check {
  label: string;
  /** rows the screen must show (both the TS emulator and the Rust screen model read them) */
  screenHas?: string[];
  turn?: "running" | "idle";
  /** what the pane mirrors as the live reply now (null = nothing) */
  mirrored?: string | null;
  /** B600's rule for a tray message stranded in the input line */
  stranded?: "enter" | "unsent" | "none";
  lastAssistant?: string;
}

export type ScenarioEvent = { t: number } & (
  | { pty: string }
  /** a raw transcript line and what the PTY tail sends the pane for it (Rust fills `stream`) */
  | { transcript: Record<string, unknown>; stream?: Record<string, unknown>[] }
  | { statusline: Record<string, unknown> }
  | { send: string; midTurn?: boolean }
  | { check: Check }
);

export function readScenario(path: string): { header: ScenarioHeader; events: ScenarioEvent[] } {
  const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim());
  const header = JSON.parse(lines[0]!) as ScenarioHeader;
  return { header, events: lines.slice(1).map((l) => JSON.parse(l) as ScenarioEvent) };
}

export interface CheckResult {
  label: string;
  t: number;
  failures: string[];
}

/** Replay a scenario; one result per check (an empty `failures` = the pane did what the check says). */
export async function replayScenario(path: string): Promise<CheckResult[]> {
  const { header, events } = readScenario(path);
  const term = new headless.Terminal({ cols: header.cols, rows: header.rows, allowProposedApi: true, scrollback: 2000 });
  const tabId = `scenario-${header.scenario}`;
  const sessionId = `scenario-sid-${header.scenario}`;
  let messages: RenderedMessage[] = [];
  let turn = { inProgress: false, startedAt: null as number | null, lastUsage: null };
  const ref = <T,>(current: T) => ({ current });
  const ctx = withTurnOwner({
    tab: { tabId },
    sessionId,
    setMessages: (f: RenderedMessage[] | ((prev: RenderedMessage[]) => RenderedMessage[])) => {
      messages = typeof f === "function" ? f(messages) : f;
    },
    setSpinnerPhase: () => {},
    setTurnState: (f: typeof turn | ((prev: typeof turn) => typeof turn)) => {
      turn = typeof f === "function" ? f(turn) : f;
    },
    setPtyActivity: () => {},
    setStuckTurn: () => {},
    dispatchAuq: () => {},
    appendSystemMsg: () => {},
    turnInProgressRef: ref(false),
    partialBuffer: ref(new Map()),
    pendingSkillBodyRef: ref(null),
    compactCardIdRef: ref(null),
    turnStartedAtRef: ref(null),
    interruptPendingRef: ref(false),
  } as unknown as StreamEventContext);

  const base = Date.UTC(2026, 10, 26, 9, 0, 0);
  // the scenario's clock: only Date is faked (the emulator writes through its own timers)
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(base);
  const results: CheckResult[] = [];
  let sends = 0;
  const poller = screenPoller(tabId);
  try {
    for (const ev of events) {
      vi.setSystemTime(base + ev.t);
      if ("pty" in ev) {
        await new Promise<void>((r) => term.write(Buffer.from(ev.pty, "base64"), r));
        poller.read(screenOf(term).viewport, base + ev.t);
      } else if ("transcript" in ev) {
        // the pane gets what the PTY tail sends (scenario_replay_tests.rs keeps `stream` equal to it)
        for (const line of ev.stream ?? []) handleStreamEvent(ctx, line as never);
      } else if ("send" in ev) {
        // what the composer does on his Enter: his bubble (in the tray while a turn runs) and the turn
        const midTurn = ev.midTurn ?? turn.inProgress;
        const bubble = { id: `user-local-scenario-${++sends}`, role: "user", contentBlocks: [{ type: "text", text: ev.send }], timestamp: base + ev.t, finalized: true, ...(midTurn ? { midTurn: "queued" } : {}) } as RenderedMessage;
        messages = [...messages, bubble];
        turnSignal(tabId, { kind: "userInput", now: base + ev.t, midTurn });
      } else if ("check" in ev) {
        results.push({ label: ev.check.label, t: ev.t, failures: judge(ev.check, term, messages, turn.inProgress, sessionId, base + ev.t) });
      }
      // statusline events ride along on the clock; no check reads them yet
    }
  } finally {
    vi.useRealTimers();
    term.dispose();
  }
  return results;
}

/**
 * The hidden screen reader's three turn signals (PtyLiveStatus's poll, use-pane-turn.ts), with the
 * poller's own readers: the spinner row published on a change (it arms or closes the turn), a moving
 * spinner as live work, the done row once no spinner is drawn. Read after each frame of bytes.
 */
function screenPoller(tabId: string) {
  let last: PtyStatus | null = null;
  let lastBeat: string | null = null;
  let lastDone: string | null = null;
  return {
    read(lines: string[], now: number) {
      const status = extractStatusFromLines(lines);
      const beat = statusBeatKey(status);
      if (beat !== null && beat !== lastBeat) turnSignal(tabId, { kind: "screenLive", now });
      lastBeat = beat;
      if (statusPublishChanged(last, status)) {
        last = status;
        turnSignal(tabId, { kind: "screenStatus", status, now, armsTurn: true });
      }
      const done = status ? null : findScreenTurnDone(lines);
      if (done !== lastDone) {
        lastDone = done;
        turnSignal(tabId, { kind: "screenDoneRow", doneRow: done, now });
      }
    },
  };
}

/** The screen as the pane's poller reads it (lib/screen-read.ts): the viewport, the rows above it, and
 *  each row's dim verdict. */
function screenOf(term: InstanceType<typeof headless.Terminal>): { viewport: string[]; above: string[]; dim: boolean[] } {
  const src = term as unknown as ScreenSource;
  const { lines, dimRows } = readScreenRows(src, term.buffer.active.getNullCell() as unknown as ScreenCell);
  return { viewport: lines, above: rowsAbove(src.buffer.active, 2000), dim: dimRows };
}

function judge(c: Check, term: InstanceType<typeof headless.Terminal>, messages: RenderedMessage[], inProgress: boolean, sessionId: string, now: number): string[] {
  const out: string[] = [];
  const { viewport, above, dim } = screenOf(term);
  for (const row of c.screenHas ?? []) {
    if (!viewport.some((l) => l.includes(row))) out.push(`screen lacks ${JSON.stringify(row)}`);
  }
  if (c.turn !== undefined) {
    const got = inProgress ? "running" : "idle";
    if (got !== c.turn) out.push(`turn ${got}, expected ${c.turn}`);
  }
  if (c.mirrored !== undefined) {
    const meta: { aboveEvent: boolean; anchor?: ReplyAnchor } = { aboveEvent: false };
    const reply = extractLiveReplyAcross(viewport, () => above, undefined, term.cols, meta);
    const shown = liveReplyShown(liveReplyFacts(messages), { inProgress, liveReply: reply, aboveEvent: meta.aboveEvent, anchor: meta.anchor ?? null });
    const got = shown ? reply : null;
    if (got !== c.mirrored) out.push(`mirrored ${JSON.stringify(got)}, expected ${JSON.stringify(c.mirrored)}`);
  }
  if (c.stranded !== undefined) {
    const composer = composerContent(viewport, dim).typed;
    const idx = strandedQueuedIndex(messages, composer, inProgress, { enqueued: (t) => ledgerHas(sessionId, t), now });
    const got = idx < 0 ? "none" : strandedNeedsEnter(inProgress, ledgerHas(sessionId, messageText(messages[idx]!))) ? "enter" : "unsent";
    if (got !== c.stranded) out.push(`stranded ${got}, expected ${c.stranded}`);
  }
  if (c.lastAssistant !== undefined) {
    const last = [...messages].reverse().find((m) => m.role === "assistant");
    const text = last ? messageText(last) : "";
    if (!text.includes(c.lastAssistant)) out.push(`last assistant ${JSON.stringify(text.slice(0, 80))}, expected ${JSON.stringify(c.lastAssistant)}`);
  }
  return out;
}
