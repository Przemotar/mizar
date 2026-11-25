// B93 (cc-update 2.1.295): what the newest assistant record says about the session it came from.
// Every record carries `message.model`; since 2.1.29x it also carries `effort` and `requestedModel`.
// A PTY session has no init record, so this is where the Report action finds the model it used to
// print as "unknown" (every report of 2026-10-07..09).

import { create } from "zustand";

export interface SessionFacts {
  model: string | null;
  effort: string | null;
}

interface SessionFactsState {
  byTab: Record<string, SessionFacts>;
  note: (tabId: string, facts: Partial<SessionFacts>) => void;
}

export const useSessionFactsStore = create<SessionFactsState>((set, get) => ({
  byTab: {},
  note: (tabId, facts) => {
    const prev = get().byTab[tabId] ?? { model: null, effort: null };
    const next = { model: facts.model ?? prev.model, effort: facts.effort ?? prev.effort };
    if (next.model === prev.model && next.effort === prev.effort) return;
    set((s) => ({ byTab: { ...s.byTab, [tabId]: next } }));
  },
}));

/** The model and effort an assistant record reports, or nulls. */
export function factsFromAssistantRecord(evt: unknown): SessionFacts {
  const e = evt as { effort?: unknown; requestedModel?: unknown; message?: { model?: unknown } } | null;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return { model: str(e?.message?.model) ?? str(e?.requestedModel), effort: str(e?.effort) };
}
