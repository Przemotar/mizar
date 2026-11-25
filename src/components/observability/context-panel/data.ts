// What the Context panel reads: the session's working folder, its ledger (refreshed with the stream), the opener for an item's text.
// B83: split out of `ContextPanel.tsx`.

import { useEffect, useState } from "react";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { useTabsStore } from "@/stores/tabsStore";
import { getContextLedger, getContextLoadText, type ContextLedger } from "@/lib/tauri";

/** The owner's rule (card L18 point 3): a short load opens INLINE, a long one in the side panel. */
const INLINE_MAX_CHARS = 600;

function useWorkingDir(sessionId: string | undefined) {
  return useTabsStore((st) => st.tabs.find((t) => t.session?.session_id === sessionId)?.session?.working_dir);
}

/** The ledger, re-read from the transcript whenever the session makes another API call. */
export function useLedger(sessionId: string | undefined) {
  const workingDir = useWorkingDir(sessionId);
  const calls = useObservabilityStore((s) => {
    const evs = sessionId ? s.eventsBySession[sessionId] : undefined;
    let n = 0;
    for (const e of evs ?? []) if (e.kind === "context_growth") n++;
    return n;
  });
  const [state, setState] = useState<{ ledger: ContextLedger | null; error: string | null }>({ ledger: null, error: null });
  const loaded = state.ledger !== null;
  useEffect(() => {
    if (!sessionId || !workingDir) return;
    let live = true;
    const t = window.setTimeout(
      () => {
        getContextLedger(workingDir, sessionId)
          .then((ledger) => live && setState({ ledger, error: null }))
          .catch((e) => live && setState((s) => ({ ledger: s.ledger, error: String(e) })));
      },
      loaded ? 800 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(t);
    };
    // `loaded` only picks the debounce; a new call count is what triggers a re-read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, workingDir, calls]);
  return { ...state, hasDir: Boolean(workingDir) };
}

/** Short text opens inline, long text in the preview drawer (Debug usage's rule). */
export function useOpener(sessionId: string) {
  const workingDir = useWorkingDir(sessionId);
  const [inline, setInline] = useState<Record<string, string>>({});
  const open = (key: string, name: string, recordUuid: string) => {
    if (inline[key] !== undefined) {
      setInline((m) => {
        const next = { ...m };
        delete next[key];
        return next;
      });
      return;
    }
    if (!recordUuid || !workingDir) return;
    void getContextLoadText(workingDir, sessionId, recordUuid)
      .then((text) => {
        if (text === null) setInline((m) => ({ ...m, [key]: "This record is no longer in the transcript." }));
        else if (text.length <= INLINE_MAX_CHARS) setInline((m) => ({ ...m, [key]: text }));
        else
          window.dispatchEvent(
            new CustomEvent("lc-open-skill-preview", {
              detail: { name, body: text, debug: true, subtitle: `${text.length.toLocaleString("en-US")} chars as stored` },
            }),
          );
      })
      .catch(() => setInline((m) => ({ ...m, [key]: "This record could not be read from the transcript." })));
  };
  return { open, inline };
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------
