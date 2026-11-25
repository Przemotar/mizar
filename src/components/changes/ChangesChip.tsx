// B430 (docs/redesign/b430/SPEC.md, variant B): the way into the Changes view, the pane header chip
// `± 6 files +95 −45`, plus the hook that feeds it from the messages the pane already parsed.
//
// Cost: the count is derived from the parsed messages (memoised on the message list, no file walk);
// `session_changes` runs once when a turn ends (and when the view opens), never on a timer.
//
// B479 (owner 2026-11-07): while the pane shows a subagent's view, the chip is THAT subagent's: its
// own file calls (published by the viewer, `SubagentConversation`), Rust's exact answer read from its
// transcript when its view opens and when a new call of its lands. A subagent that changed nothing
// hides the chip (the session's numbers there read as the subagent's). Closing the view clears it.

import { useEffect, useMemo } from "react";
import type { RenderedMessage } from "@/lib/claude-session";
import { touchedSummary } from "@/lib/session-changes";
import { sessionChanges } from "@/lib/tauri";
import { chipNumbers, useChangesViewStore } from "@/stores/changesViewStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import type { Tab } from "@/stores/tabsStore";
import "./changes-view.css";

/** StreamView: publish this pane's live summary (the chip's count while a turn runs). */
export function useChangesSummary(tabId: string, messages: readonly RenderedMessage[], cwd: string | undefined): void {
  const summary = useMemo(() => touchedSummary(messages, cwd), [messages, cwd]);
  useEffect(() => {
    useChangesViewStore.getState().setSummary(tabId, summary);
  }, [tabId, summary]);
}

function Nums({ added, removed }: { added: number; removed: number }) {
  return (
    <>
      {added > 0 && <span className="lc-ch-add">+{added}</span>}
      {removed > 0 && <span className="lc-ch-del">−{removed}</span>}
    </>
  );
}

const plural = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/** The pane header chip. Shown once the session wrote a file; a click opens / closes the view. */
export function ChangesChip({ tab }: { tab: Tab }) {
  const pane = useChangesViewStore((s) => s.byTab[tab.tabId]);
  const lastEnd = usePaneActivityStore((s) => s.byTab[tab.tabId]?.lastEndTurnTs ?? 0);
  const sub = pane?.subagent ?? null;
  const has = (pane?.summary.files ?? 0) > 0;
  const open = pane?.open ?? false;
  const sessionId = tab.session?.session_id;
  const cwd = tab.session?.working_dir;
  // B479: the subagent's exact numbers, once its transcript is read, again when a call of its lands
  // (the summary moved) and once when the Changes view closes. While the view is open it reads them
  // itself.
  const subId = sub?.agentId;
  const subKey = sub?.summary ? `${sub.summary.files}:${sub.summary.added}:${sub.summary.removed}` : "";
  useEffect(() => {
    if (!subId || !subKey || open || !sessionId || !cwd) return;
    let live = true;
    sessionChanges(cwd, sessionId, "session", [], subId)
      .then((a) => live && useChangesViewStore.getState().setSubagentExact(tab.tabId, subId, a))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [subId, subKey, open, sessionId, cwd, tab.tabId]);
  // A turn ended: read the exact numbers once (the transcript's backups, not the calls' sum). While
  // the view is open it reads them itself - one call per turn end, not two.
  useEffect(() => {
    if (!has || open || !sessionId || !cwd || !lastEnd || sub) return;
    let live = true;
    sessionChanges(cwd, sessionId, "session")
      .then((a) => live && useChangesViewStore.getState().setExact(tab.tabId, a))
      .catch(() => {});
    return () => {
      live = false;
    };
    // `open` and `sub` are read, not watched: closing a view must not read again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [has, sessionId, cwd, lastEnd, tab.tabId]);
  const n = chipNumbers(pane);
  if (sub ? !sub.summary || n.files === 0 : !has || n.files === 0) return null;
  return (
    <button
      type="button"
      className="lc-ch-chip"
      data-testid="changes-chip"
      data-scope={sub ? "subagent" : "session"}
      aria-pressed={open}
      title={
        sub
          ? open
            ? "Back to the subagent's conversation (Esc)"
            : `What this subagent changed (not the whole session) - review its files`
          : open
            ? "Back to the conversation (Esc)"
            : "What this session changed - review the files"
      }
      onClick={() => useChangesViewStore.getState().toggle(tab.tabId)}
    >
      <span aria-hidden>±</span>
      <span className="n">{plural(n.files)}</span>
      <Nums added={n.added} removed={n.removed} />
      {open && <span className="lc-ch-esc">Esc</span>}
    </button>
  );
}
