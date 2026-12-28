// T328 Phase 3: system notification line (init, retry, hook events).
// Dim italic, single line, opacity 0.7.
//
// s698 #16c (user: "you display this context in an ugly way"): MULTI-LINE system text — e.g. a local
// command's stdout (/context, /cost), which is column-formatted TUI output — renders as a
// monospace pre-wrap block so the newlines/alignment survive, instead of collapsing into one
// run-on italic paragraph. Single-line notifications keep the original dim-italic look.

import { hasCellGlyphs, withCellGlyphs } from "@/lib/cell-glyphs";
import { PLUGIN_NOTICE_TITLE } from "@/lib/plugin-notice";
import { RECAP_TITLE } from "@/lib/recap";
import { OPEN_BACKGROUND_EVENT, splitStillRunning } from "@/lib/background-redirect";
import { START_HOOKS_TITLE, SLOW_HOOKS_TITLE, slowHooksOf, charsLabel, type StartHook } from "@/lib/start-hooks";
import { hookStatusOk, hooksCountLabel, isEmptyAnswer, shownHooks, type TurnHook, type TurnHooks } from "@/lib/turn-hooks";
import { useState } from "react";
import { ExpandCaret } from "@/components/ui/icons";
import { BoxAwareMarkdown } from "./BoxAwareMarkdown";
import "./slow-hooks.css";

interface Props {
  text: string;
  /** s836 point M: the detail the LINE must not carry - e.g. the full path behind a basename. */
  title?: string;
  /** B526: on a done line, the hooks that ran at the turn's end. */
  hooks?: TurnHooks;
}

export function SystemTextMessage({ text, title, hooks }: Props) {
  // B549: hooks that succeeded with nothing to say do not mark the done line
  const loud = hooks ? shownHooks(hooks) : [];
  if (loud.length > 0) return <DoneLineWithHooks text={text} hooks={loud} />;
  // B486: a plugin's notices, one card signed by the plugin
  if (title?.startsWith(PLUGIN_NOTICE_TITLE)) return <PluginNoticeCard name={title.slice(PLUGIN_NOTICE_TITLE.length)} text={text} />;
  // B487: what the start's hooks added to the model's context, one quiet folded row
  if (title === START_HOOKS_TITLE) return <StartHooksRow text={text} />;
  // B929: the start hooks Claude Code stopped at their limit, the same quiet folded row
  if (title === SLOW_HOOKS_TITLE) return <SlowHooksRow text={text} />;
  // B534: a recap draws no row (Messages drops it; the card above the input reads it)
  if (title === RECAP_TITLE) return null;
  if (text.includes("\n")) {
    return (
      <pre
        style={{
          fontSize: 11.5,
          lineHeight: 1.45,
          fontFamily: "var(--font-mono)",
          color: "var(--fg-secondary)",
          whiteSpace: "pre-wrap",
          background: "color-mix(in oklch, var(--fg-muted) 7%, transparent)",
          border: "1px solid var(--border)",
          borderRadius: 6,
          padding: "8px 10px",
          margin: "6px 0",
          overflowX: "auto",
        }}
      >
        {/* B250 B15: the /context grid's glyphs take one cell each, so its legend keeps its column */}
        {hasCellGlyphs(text) ? withCellGlyphs(text) : text}
      </pre>
    );
  }
  return (
    <div
      data-testid="system-note"
      title={title}
      style={{
        fontSize: 12,
        color: "var(--fg-muted)",
        fontStyle: "italic",
        margin: "2px 0",
      }}
    >
      <DoneText text={text} />
    </div>
  );
}

/** B536: a done line's "1 shell still running" opens the background view while it still runs (the
 *  pane carries `data-bg-running` then; CSS makes the words a link only then, plain text after). */
function DoneText({ text }: { text: string }) {
  const parts = splitStillRunning(text);
  if (!parts) return <>{text}</>;
  const [before, words, after] = parts;
  return (
    <>
      {before}
      <button
        type="button"
        className="lc-done-bg"
        data-testid="done-line-bg"
        title="What it runs and its output so far"
        onClick={(e) => e.currentTarget.dispatchEvent(new CustomEvent(OPEN_BACKGROUND_EVENT, { bubbles: true }))}
      >
        {words}
      </button>
      {after}
    </>
  );
}

/** B486 (owner 2026-11-08; the maintainer's pick: as recommended): the notices a plugin printed in a row - at a
 *  session's start its last end, its open list, "or tell me what you want" - as ONE card signed by
 *  the plugin, each line kept whole (they were cut at 300 characters under "ℹ Claude Code:"). */
function PluginNoticeCard({ name, text }: { name: string; text: string }) {
  const lines = text.split("\n").filter((l) => l.trim());
  return (
    <div
      data-testid="plugin-notice"
      style={{
        margin: "6px 0",
        padding: "8px 12px",
        borderLeft: "2px solid var(--border-strong, var(--border))",
        background: "color-mix(in srgb, var(--bg-elevated) 99%, transparent)",
        borderRadius: 6,
        fontSize: 12.5,
        lineHeight: 1.5,
        color: "var(--fg-secondary, var(--fg-primary))",
      }}
    >
      <div
        data-testid="plugin-notice-sender"
        style={{ fontSize: 11, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--fg-muted)", marginBottom: 4 }}
      >
        {`The ${name} plugin`}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {lines.map((l, i) => (
          <div key={i} data-testid="plugin-notice-line">
            <BoxAwareMarkdown text={l} boxTestId="plugin-notice-table" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** B487 (owner 2026-11-08; the maintainer's pick: as recommended): "Start hooks added context · 2 · 4.2k chars",
 *  folded; open, each hook's name and the text the model got. Quiet like a finished action row. */
function StartHooksRow({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  let hooks: StartHook[] = [];
  try {
    const v = JSON.parse(text) as unknown;
    if (Array.isArray(v)) hooks = v as StartHook[];
  } catch {
    /* a malformed row draws nothing */
  }
  if (hooks.length === 0) return null;
  const total = hooks.reduce((n, h) => n + (h.chars || h.content.length), 0);
  return (
    <div data-testid="start-hooks" style={{ margin: "4px 0" }}>
      <button
        type="button"
        data-testid="start-hooks-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="The text the session's start hooks put into the model's context. Claude Code's screen does not show it."
        style={{
          background: "transparent",
          border: "none",
          padding: 0,
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          gap: 6,
          fontSize: 12,
          color: "var(--fg-muted)",
        }}
      >
        <ExpandCaret expanded={open} />
        <span>
          Start hooks added context · {hooks.length} · {charsLabel(total)}
        </span>
      </button>
      {open && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6, paddingLeft: 14 }}>
          {hooks.map((h, i) => (
            <div key={i} data-testid="start-hook">
              <div style={{ fontSize: 11, letterSpacing: "0.04em", color: "var(--fg-muted)", marginBottom: 2 }}>
                {h.name}
                {h.chars > h.content.length ? ` · first ${charsLabel(h.content.length)} of ${charsLabel(h.chars)}` : ""}
              </div>
              <pre
                style={{
                  fontSize: 11.5,
                  lineHeight: 1.45,
                  fontFamily: "var(--font-mono)",
                  color: "var(--fg-secondary)",
                  whiteSpace: "pre-wrap",
                  background: "color-mix(in oklch, var(--fg-muted) 7%, transparent)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  padding: "8px 10px",
                  margin: 0,
                  maxHeight: 320,
                  overflow: "auto",
                }}
              >
                {h.content}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** B526 (owner 2026-11-18, the maintainer's pick H2): the turn's done line with "· 2 hooks" at its end; the count
 *  opens each hook that ran at the turn's end - its kind, status, time and what it answered. */
function DoneLineWithHooks({ text, hooks }: { text: string; hooks: TurnHook[] }) {
  const [open, setOpen] = useState(false);
  const statusOk = hookStatusOk;
  const preStyle = {
    fontSize: 11.5,
    lineHeight: 1.45,
    fontFamily: "var(--font-mono)",
    color: "var(--fg-secondary)",
    whiteSpace: "pre-wrap" as const,
    background: "color-mix(in oklch, var(--fg-muted) 7%, transparent)",
    border: "1px solid var(--border)",
    borderRadius: 6,
    padding: "6px 10px",
    margin: 0,
    maxHeight: 240,
    overflow: "auto",
  };
  const quiet = { fontFamily: "var(--font-body)", fontStyle: "italic" as const, color: "var(--fg-muted)" };
  return (
    <div data-testid="done-line-hooks" style={{ margin: "2px 0" }}>
      <div data-testid="system-note" style={{ fontSize: 12, color: "var(--fg-muted)", fontStyle: "italic" }}>
        <DoneText text={text} /> ·{" "}
        <button
          type="button"
          data-testid="done-line-hooks-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          title={open ? "Hide what the hooks answered" : "The hooks that ran at the end of this turn - click to see what each answered"}
          style={{
            background: "transparent",
            border: "none",
            padding: 0,
            font: "inherit",
            fontStyle: "normal",
            color: "var(--fg-secondary)",
            borderBottom: "1px dotted var(--fg-muted)",
            cursor: "pointer",
          }}
        >
          {hooksCountLabel(hooks.length)}
        </button>
      </div>
      {open && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, margin: "6px 0 2px", paddingLeft: 14 }}>
          {hooks.map((h, i) => (
            <div key={i} data-testid="turn-hook" style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <div style={{ fontSize: 11, letterSpacing: "0.03em", color: "var(--fg-muted)", display: "flex", gap: 8, flexWrap: "wrap" }}>
                <span>end of turn</span>
                <span>{h.kind}</span>
                {h.status !== null && (
                  <span style={{ color: statusOk(h.status) ? "var(--fg-ok)" : "var(--fg-danger)" }}>
                    {h.kind === "HTTP" ? h.status : `exit ${h.status}`}
                  </span>
                )}
                {h.ms !== null && <span>{h.ms} ms</span>}
              </div>
              <pre style={preStyle} data-testid="turn-hook-output">
                {h.output.trim() === "" ? (
                  <span style={quiet}>no output</span>
                ) : isEmptyAnswer(h.output) ? (
                  <>
                    {h.output.trim()}
                    {"  "}
                    <span style={quiet}>empty answer</span>
                  </>
                ) : (
                  h.output
                )}
              </pre>
              {h.stderr.trim() && (
                <pre style={{ ...preStyle, color: "var(--fg-danger)" }} data-testid="turn-hook-stderr">
                  {h.stderr}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** B929 (D0096): "4 start hooks were too slow and were skipped", folded; open, each one's name and limit. */
function SlowHooksRow({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const hooks = slowHooksOf(text);
  if (hooks.length === 0) return null;
  const n = hooks.length;
  return (
    <div className="lc-slow-hooks" data-testid="slow-hooks">
      <button type="button" data-testid="slow-hooks-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)} title="Claude Code stops a start hook at its time limit; the session starts without what it would have added.">
        <ExpandCaret expanded={open} />
        <span>{n === 1 ? "1 start hook was too slow and was skipped" : `${n} start hooks were too slow and were skipped`}</span>
      </button>
      {open && (
        <ul>
          {hooks.map((h, i) => (
            <li key={i} data-testid="slow-hook" title={h.command || undefined}>
              <span className="name">{h.name}</span>
              {h.limitMs !== null && <span className="limit">limit {h.limitMs / 1000} s</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
