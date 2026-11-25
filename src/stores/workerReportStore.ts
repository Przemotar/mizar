// T1850 (owner s850) - when a session's newest subagent report was written, per session id.
//
// The subagent panel (`SubagentStrip`) is the one place that reads the reports; the pane shell is
// the one place that decides attention (sound + toast). This carries the one number between them:
// the newest report time, which only ever grows. Cleared with the session.

import { create } from "zustand";

interface WorkerReportState {
  latestBySession: Record<string, number>;
  /** Record the newest report time seen for `sessionId`; an older one changes nothing. */
  publish: (sessionId: string, atMs: number) => void;
  clearSession: (sessionId: string) => void;
}

export const useWorkerReportStore = create<WorkerReportState>((set) => ({
  latestBySession: {},
  publish: (sessionId, atMs) =>
    set((s) => ((s.latestBySession[sessionId] ?? 0) >= atMs ? s : { latestBySession: { ...s.latestBySession, [sessionId]: atMs } })),
  clearSession: (sessionId) =>
    set((s) => {
      if (!(sessionId in s.latestBySession)) return s;
      const next = { ...s.latestBySession };
      delete next[sessionId];
      return { latestBySession: next };
    }),
}));
