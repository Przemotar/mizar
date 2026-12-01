// B633: the open "Rewind to here" card per session, and the run that drives Claude Code's own
// /rewind (lib/rewind.ts) through the pane's PTY and screen. A finished rewind is announced with
// `lc-rewind-done`; the pane (stream-view/use-rewind-done.ts) cuts the conversation, says what
// happened and hands his words back to the composer.

import { create } from "zustand";
import { composerContent } from "@/lib/pty-activity";
import { ptyAutoWrite } from "@/lib/pty-auto-write";
import { readScreen } from "@/lib/pty-screen-registry";
import { withSessionDrive } from "@/lib/subagent-direct";
import { writeSession } from "@/lib/tauri";
import { invoke } from "@tauri-apps/api/core";
import { driveRewind, type RewindChoice, type RewindIo, type RewindResult, type RewindTarget } from "@/lib/rewind";

export interface RewindCardState {
  msgId: string;
  choice: RewindChoice;
  phase: "confirm" | "running";
  error: string | null;
}

interface RewindStore {
  bySession: Record<string, RewindCardState | undefined>;
  open: (sessionId: string, msgId: string, choice: RewindChoice) => void;
  choose: (sessionId: string, choice: RewindChoice) => void;
  set: (sessionId: string, patch: Partial<RewindCardState>) => void;
  close: (sessionId: string) => void;
}

export const useRewindStore = create<RewindStore>((set) => ({
  bySession: {},
  open: (sessionId, msgId, choice) =>
    set((s) => ({ bySession: { ...s.bySession, [sessionId]: { msgId, choice, phase: "confirm", error: null } } })),
  choose: (sessionId, choice) =>
    set((s) => {
      const cur = s.bySession[sessionId];
      if (!cur || cur.phase === "running") return s;
      return { bySession: { ...s.bySession, [sessionId]: { ...cur, choice, error: null } } };
    }),
  set: (sessionId, patch) =>
    set((s) => {
      const cur = s.bySession[sessionId];
      return cur ? { bySession: { ...s.bySession, [sessionId]: { ...cur, ...patch } } } : s;
    }),
  close: (sessionId) =>
    set((s) => {
      const { [sessionId]: _gone, ...rest } = s.bySession;
      return { bySession: rest };
    }),
}));

export interface RewindDone {
  sessionId: string;
  msgId: string;
  choice: RewindChoice;
  /** what Claude Code put back into its input line (a conversation rewind) */
  back: string | null;
  words: string;
}

/** The real IO: the pane's screen, Claude Code's own keys (logged with their reason), the command. */
function ptyIo(sessionId: string): RewindIo {
  return {
    read: () => readScreen(sessionId),
    keys: (keys) => ptyAutoWrite(sessionId, keys, "rewind-drive"),
    command: (text) => writeSession(sessionId, text),
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

/** Drive the rewind; on success the pane is told (`lc-rewind-done`). One drive per session. */
export async function runRewind(sessionId: string, msgId: string, target: RewindTarget, choice: RewindChoice, io: RewindIo = ptyIo(sessionId)): Promise<RewindResult> {
  const blocked = rewindBlocked(io);
  if (blocked) return { ok: false, reason: blocked };
  const r = await withSessionDrive(sessionId, () => driveRewind(io, target, choice));
  if (!r) return { ok: false, reason: "Another drive of this session is running; try again in a moment." };
  if (r.ok) {
    // B710: Claude Code records a conversation rewind only with the next message; until then a
    // re-read of the transcript would show the rewound turns, so the pane notes it for the reader
    if (choice !== "code") void noteRewind(sessionId, target).catch((e) => console.warn("note_rewind failed", e));
    const detail: RewindDone = { sessionId, msgId, choice, back: r.back, words: target.words };
    window.dispatchEvent(new CustomEvent("lc-rewind-done", { detail }));
  }
  return r;
}

/** B710: the rewound message for the transcript reader (`note_rewind`), until Claude Code's next
 *  message records the rewind itself. */
export function noteRewind(sessionId: string, target: RewindTarget): Promise<void> {
  return invoke("note_rewind", { sessionUuid: sessionId, words: target.words, sameAfter: target.sameAfter });
}

/** Why a rewind cannot start now (no screen, his text in Claude Code's input line), or null. */
export function rewindBlocked(io: RewindIo): string | null {
  const s = io.read();
  if (!s) return "This pane has no Claude Code screen to drive.";
  const typed = composerContent(s.lines, s.dimRows).typed;
  if (typed && typed.trim()) return "Claude Code's input line holds text; send or clear it first.";
  return null;
}
