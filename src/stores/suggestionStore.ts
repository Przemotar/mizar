// s836 point O - Claude Code's own SUGGESTED next message, per session.
//
// The owner's "Unsent text" bar showed "Ok, I keep testing and posting more..." - a sentence he
// never typed. Claude Code 2.1.x proposes the next message as DIM text inside its composer (Tab
// accepts it in the TUI); the launcher read the composer as stripped text and could not tell that
// from something he had typed.
//
// s841 point 1 (owner obs 17): it is drawn where Claude Code draws it - as grey ghost text inside
// the launcher's own composer, accepted with Tab. Not a chip, and never the amber bar.

import { create } from "zustand";

interface SuggestionState {
  /** sessionId -> the suggestion currently on screen (null = none). */
  bySession: Record<string, string | null>;
  set: (sessionId: string, text: string | null) => void;
  clear: (sessionId: string) => void;
}

export const useSuggestionStore = create<SuggestionState>((set) => ({
  bySession: {},
  set: (sessionId, text) =>
    set((s) =>
      s.bySession[sessionId] === text
        ? s
        : { ...s, bySession: { ...s.bySession, [sessionId]: text } },
    ),
  clear: (sessionId) =>
    set((s) => ({ ...s, bySession: { ...s.bySession, [sessionId]: null } })),
}));
