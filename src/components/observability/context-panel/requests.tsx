// B209 (cc-update 2.1.300 idea, owner 2026-10-18 "go with everything now"): the Context panel's
// Requests view - what Claude Code actually sent, from the request records it writes into the
// transcript since 2.1.300 (src-tauri/src/request_log.rs). The last request (model, effort, max
// tokens, thinking, betas; the system prompt and tool schemas it carried, measured in characters,
// with the exact prompt one click away), the count per source (the conversation or a side query
// such as compaction), and the recent requests, a new system prompt / tool set marked.

import { useEffect, useState } from "react";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { useTabsStore } from "@/stores/tabsStore";
import { getRequestLog, getRequestSystemPrompt, type RequestLog, type RequestRow, type RequestShape } from "@/lib/tauri";
import { formatTokensCompact } from "@/lib/statusline-bridge";

/** Claude Code's `querySource` in words; an unknown one shows as written. */
export function sourceLabel(source: string): string {
  const known: Record<string, string> = {
    repl_main_thread: "conversation",
    compact: "compaction",
    agent: "subagent",
    sdk: "SDK",
  };
  return known[source] ?? source.replace(/_/g, " ");
}

/** "~12.3k tok" from characters and the session's chars-per-token. */
export function estTokens(chars: number, charsPerToken: number): string {
  const t = chars / Math.max(1, charsPerToken);
  return `~${formatTokensCompact(t)} tok`;
}

const time = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
};

function useRequestLog(sessionId: string) {
  const workingDir = useTabsStore((st) => st.tabs.find((t) => t.session?.session_id === sessionId)?.session?.working_dir);
  // re-read whenever the session makes another API call (the Context panel's own trigger)
  const calls = useObservabilityStore((s) => (s.eventsBySession[sessionId] ?? []).filter((e) => e.kind === "context_growth").length);
  const [state, setState] = useState<{ log: RequestLog | null; error: string | null }>({ log: null, error: null });
  useEffect(() => {
    if (!workingDir) return;
    let live = true;
    getRequestLog(workingDir, sessionId)
      .then((log) => live && setState({ log, error: null }))
      .catch((e) => live && setState((s) => ({ log: s.log, error: String(e) })));
    return () => {
      live = false;
    };
  }, [sessionId, workingDir, calls]);
  return { ...state, workingDir };
}

export function RequestsView({ sessionId, charsPerToken }: { sessionId: string; charsPerToken: number }) {
  const { log, error, workingDir } = useRequestLog(sessionId);
  const [toolsOpen, setToolsOpen] = useState(false);
  if (!log) return <div className="lc-ctx-empty">{error ? `The transcript could not be read: ${error}` : "Reading the transcript…"}</div>;
  if (log.total === 0)
    return (
      <div className="lc-ctx-empty" data-testid="context-requests-empty">
        No request records in this transcript. Claude Code writes them since 2.1.300.
      </div>
    );
  const last = log.recent[log.recent.length - 1]!;
  const shape = log.shapes.find((s) => s.hash === last.shape_hash);
  const showPrompt = (sh: RequestShape) => {
    if (!workingDir) return;
    void getRequestSystemPrompt(workingDir, sessionId, sh.hash).then((text) =>
      window.dispatchEvent(
        new CustomEvent("lc-open-skill-preview", {
          detail: {
            name: "System prompt",
            body: text ?? "This request's system prompt is no longer in the transcript.",
            debug: true,
            subtitle: `${sh.system_chars.toLocaleString("en-US")} chars in ${sh.system_blocks.length} block(s), exactly as sent`,
          },
        }),
      ),
    );
  };
  return (
    <div className="lc-ctx-req" data-testid="context-requests">
      <div className="lc-ctx-sec">Last request · {time(last.timestamp)}</div>
      <dl className="lc-ctx-kv" data-testid="context-requests-last">
        <dt>source</dt>
        <dd>{sourceLabel(last.source)}</dd>
        <dt>model</dt>
        <dd>
          {last.model ?? "?"}
          {last.effort ? ` · ${last.effort}` : ""}
        </dd>
        {last.thinking && (
          <>
            <dt>thinking</dt>
            <dd>{last.thinking}</dd>
          </>
        )}
        {last.max_tokens !== null && (
          <>
            <dt>max output</dt>
            <dd>{last.max_tokens.toLocaleString("en-US")} tok</dd>
          </>
        )}
        <dt>betas</dt>
        <dd>{last.betas}</dd>
        {shape && (
          <>
            <dt>system prompt</dt>
            <dd>
              {shape.system_chars.toLocaleString("en-US")} chars <span className="lc-ctx-est">{estTokens(shape.system_chars, charsPerToken)}</span>{" "}
              <button type="button" className="lc-ctx-link" data-testid="context-requests-prompt" onClick={() => showPrompt(shape)}>
                show
              </button>
            </dd>
            <dt>tools</dt>
            <dd>
              {shape.tools.length} · {shape.tools_chars.toLocaleString("en-US")} chars{" "}
              <span className="lc-ctx-est">{estTokens(shape.tools_chars, charsPerToken)}</span>{" "}
              <button type="button" className="lc-ctx-link" data-testid="context-requests-tools" aria-expanded={toolsOpen} onClick={() => setToolsOpen((v) => !v)}>
                {toolsOpen ? "hide" : "list"}
              </button>
            </dd>
          </>
        )}
        {last.version && (
          <>
            <dt>Claude Code</dt>
            <dd>{last.version}</dd>
          </>
        )}
      </dl>
      {toolsOpen && shape && (
        <div className="lc-ctx-items" data-testid="context-requests-toollist">
          {shape.tools.map((t) => (
            <div key={t.name} className="lc-ctx-it">
              <span />
              <span className="lc-ctx-lb">{t.name}</span>
              <span className="lc-ctx-tk">
                <span className="lc-ctx-est">{estTokens(t.chars, charsPerToken)}</span>
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="lc-ctx-sec lc-ctx-req-gap">
        {log.total} request{log.total === 1 ? "" : "s"} ·{" "}
        {log.by_source.map((s, i) => (
          <span key={s.source}>
            {i > 0 ? " · " : ""}
            {sourceLabel(s.source)} {s.count}
          </span>
        ))}
      </div>
      <div className="lc-ctx-items" data-testid="context-requests-list">
        {[...log.recent].reverse().map((r: RequestRow, i) => (
          <div key={`${r.timestamp}-${i}`} className="lc-ctx-it lc-ctx-reqrow" data-testid="context-requests-row">
            <span className="lc-ctx-dim">{time(r.timestamp)}</span>
            <span className="lc-ctx-lbw">
              <span className="lc-ctx-lb">
                {sourceLabel(r.source)} · {r.model ?? "?"}
                {r.effort ? ` · ${r.effort}` : ""}
              </span>
              {r.shape_changed && (
                <span className="lc-ctx-flag" title="This request carried a different system prompt or tool set than the one before" data-testid="context-requests-new-shape">
                  new prompt / tools
                </span>
              )}
            </span>
            <span />
          </div>
        ))}
      </div>
      <div className="lc-ctx-foot">
        From the request records Claude Code writes into the transcript. Characters are exact; ~ = characters / {charsPerToken.toFixed(2)}.
        {log.total > log.recent.length ? ` The newest ${log.recent.length} of ${log.total} are listed.` : ""}
      </div>
    </div>
  );
}
