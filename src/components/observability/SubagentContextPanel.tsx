// T1888 (s852) - the Context panel for a SUBAGENT (owner s852 14:58: "in the worker this debug
// usage view and the live panel could work too").
//
// A worker has one long turn, so the session panel's per-turn tabs say little about it. This panel
// answers the three questions the orchestrator had to answer by hand for an 820k-context worker:
// how big is the context now (and at its peak), how did it grow call by call, and what fills it.
// Plain numbers are measured (API usage records, character counts); "≈" is derived; a figure the
// transcript does not carry reads "unknown", never 0.

import { useMemo } from "react";
import type { ObservabilityEvent } from "@/lib/tauri";
import type { SubagentContextBreakdown } from "@/lib/subagent-view";
import { charsPerTokenOf } from "@/lib/conversation-new";
import { formatTokensCompact } from "@/lib/statusline-bridge";

const h3: React.CSSProperties = {
  fontSize: 11,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: "var(--fg-muted)",
  margin: "12px 0 4px",
  fontWeight: 590,
};
const row: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr) auto auto",
  gap: 8,
  alignItems: "baseline",
  padding: "1px 0",
  color: "var(--fg-secondary)",
};
const num: React.CSSProperties = { fontVariantNumeric: "tabular-nums", textAlign: "right", whiteSpace: "nowrap" };
const muted: React.CSSProperties = { color: "var(--fg-muted)" };

/** Measured tokens, or "unknown" when the transcript does not carry them. */
function tokOrUnknown(n: number | null): string {
  return n === null ? "unknown" : formatTokensCompact(n);
}

function chars(n: number | null): string {
  if (n === null) return "unknown";
  return `${formatTokensCompact(n)} ch`;
}

function Kpi({ value, label, title, testId }: { value: string; label: string; title: string; testId: string }) {
  return (
    <div title={title} style={{ fontSize: 11, color: "var(--fg-muted)" }}>
      <b data-testid={testId} style={{ display: "block", fontSize: 16, color: "var(--fg-primary)", fontVariantNumeric: "tabular-nums", fontWeight: 590 }}>
        {value}
      </b>
      {label}
    </div>
  );
}

function Row({ label, sub, right, tokens, testId, title }: { label: string; sub?: string; right: string; tokens: string; testId: string; title: string }) {
  return (
    <div style={row} data-testid={testId} title={title}>
      <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {label}
        {sub && <span style={muted}> {sub}</span>}
      </span>
      <span style={{ ...num, ...muted }}>{right}</span>
      <span style={{ ...num, minWidth: 52 }}>{tokens}</span>
    </div>
  );
}

export function SubagentContextPanel({
  context,
  events,
  error,
}: {
  context: SubagentContextBreakdown | null;
  events: ObservabilityEvent[] | undefined;
  error: string | null;
}) {
  const { cpt } = useMemo(() => charsPerTokenOf(events), [events]);
  const approx = (c: number | null) => (c === null ? "unknown" : `≈${formatTokensCompact(Math.round(c / cpt))}`);
  return (
    <aside
      data-testid="subagent-context-panel"
      className="lc-side-body lc-sa-ctx"
    >
      <div style={{ ...h3, marginTop: 0 }}>Context</div>
      {error && <div style={{ color: "var(--color-red-600)" }}>{error}</div>}
      {!context ? (
        <div style={muted}>Reading this subagent's transcript…</div>
      ) : (
        <Body context={context} approx={approx} cpt={cpt} />
      )}
      <div style={{ ...muted, fontSize: 11, marginTop: 12 }}>
        Plain numbers are measured (API usage records, character counts); ≈ numbers are derived (characters /{" "}
        {cpt.toFixed(2)}, image size). Refreshes every few seconds while the view is open.
      </div>
    </aside>
  );
}

function Body({ context: c, approx, cpt }: { context: SubagentContextBreakdown; approx: (n: number | null) => string; cpt: number }) {
  const maxCtx = Math.max(1, ...c.growth.map((p) => p.context));
  const own = c.text_chars + (c.thinking_chars ?? 0) + c.tool_input_chars;
  return (
    <>
      <div style={{ display: "flex", gap: 14, margin: "4px 0 8px" }}>
        <Kpi testId="sa-ctx-now" value={tokOrUnknown(c.current)} label="context now" title="Measured: the last API call's input + cache read + cache write" />
        <Kpi testId="sa-ctx-peak" value={tokOrUnknown(c.peak)} label="peak" title="Measured: the largest context of any call in this run" />
        <Kpi testId="sa-ctx-calls" value={String(c.api_calls)} label="API calls" title="Measured: distinct model calls in this subagent's transcript" />
      </div>
      <div style={{ ...muted, fontSize: 11 }} data-testid="sa-ctx-writes">
        cache writes {formatTokensCompact(c.cache_writes)} · output {formatTokensCompact(c.output_tokens)} tok (measured)
      </div>

      <div style={h3}>Growth over the run (per call)</div>
      {c.growth.length === 0 ? (
        <div style={muted}>No model call yet.</div>
      ) : (
        <div style={{ display: "flex", alignItems: "flex-end", gap: 1, height: 52 }} data-testid="sa-ctx-growth">
          {c.growth.map((p, i) => (
            <i
              key={i}
              title={`Call ${i + 1}: ${formatTokensCompact(p.context)} (measured)${p.ts_ms ? ` · ${new Date(p.ts_ms).toLocaleTimeString()}` : ""}`}
              style={{
                flex: 1,
                minWidth: 1,
                display: "block",
                height: `${Math.max(4, (p.context / maxCtx) * 100)}%`,
                borderRadius: "1px 1px 0 0",
                background: "var(--border-strong)",
              }}
            />
          ))}
        </div>
      )}

      <div style={h3}>What fills it</div>
      <Row
        testId="sa-fill-start"
        label="Start"
        sub="system prompt + instruction files + brief"
        right={c.brief_chars === null ? "" : `brief ${chars(c.brief_chars)}`}
        tokens={tokOrUnknown(c.start)}
        title="Measured: the first call's context. It holds Claude Code's system prompt, tool definitions, the instruction files and the dispatch brief."
      />
      <Row
        testId="sa-fill-own"
        label="Own output"
        right={chars(c.thinking_chars === null ? null : own)}
        tokens={approx(c.thinking_chars === null ? null : own)}
        title={`What the agent wrote: text ${chars(c.text_chars)} · thinking ${chars(c.thinking_chars)} · tool calls (edit payloads, commands) ${chars(c.tool_input_chars)}. Tokens derived from characters.`}
      />
      <div style={{ paddingLeft: 10 }}>
        <Row testId="sa-fill-text" label="text" right={chars(c.text_chars)} tokens={approx(c.text_chars)} title="The agent's prose" />
        <Row testId="sa-fill-thinking" label="thinking" right={chars(c.thinking_chars)} tokens={approx(c.thinking_chars)} title={c.thinking_chars === null ? "The transcript keeps the thinking blocks without their text" : "The agent's thinking"} />
        <Row testId="sa-fill-calls" label="tool calls" sub="edit payloads, commands" right={chars(c.tool_input_chars)} tokens={approx(c.tool_input_chars)} title="The inputs of every tool call" />
      </div>
      <Row
        testId="sa-fill-results"
        label="Tool results (text)"
        right={chars(c.tool_result_chars)}
        tokens={approx(c.tool_result_chars)}
        title="What the tools returned, as text. Tokens derived from characters."
      />
      <div style={{ paddingLeft: 10 }}>
        {c.tool_results.slice(0, 8).map((t) => (
          <Row
            key={t.tool}
            testId="sa-fill-tool"
            label={t.tool}
            sub={`x${t.count}`}
            right={chars(t.chars)}
            tokens={approx(t.chars)}
            title={`${t.count} result(s) from ${t.tool}, ${t.chars.toLocaleString("en-US")} characters`}
          />
        ))}
      </div>
      <Row
        testId="sa-fill-images"
        label="Images"
        sub={`x${c.images}`}
        right={c.images_unsized > 0 ? `${c.images_unsized} unsized` : ""}
        tokens={c.image_tokens_est === null ? "unknown" : `≈${formatTokensCompact(c.image_tokens_est)}`}
        title={
          c.image_tokens_est === null
            ? "The transcript carries no token count per image and no image size could be read"
            : `Estimate from each image's size (about width x height / 750 tokens after the model's resize); the transcript carries no per-image token count.${c.images_unsized > 0 ? ` ${c.images_unsized} image(s) could not be sized and are not in the estimate.` : ""}`
        }
      />
      <div style={{ ...muted, fontSize: 11, marginTop: 6 }}>≈ tokens = characters / {cpt.toFixed(2)}.</div>
    </>
  );
}
