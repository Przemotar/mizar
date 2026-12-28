// A line of the conversation that nobody wrote: how long a turn took, what a command printed, a plugin's notices, what the
// start's hooks added. Quiet, one look for all (messages.css).
import { useState, type ReactNode } from "react";
import { hasCellGlyphs, withCellGlyphs } from "@/lib/cell-glyphs";
import { PLUGIN_NOTICE_TITLE } from "@/lib/plugin-notice";
import { RECAP_TITLE } from "@/lib/recap";
import { OPEN_BACKGROUND_EVENT, splitStillRunning } from "@/lib/background-redirect";
import { START_HOOKS_TITLE, SLOW_HOOKS_TITLE, slowHooksOf, charsLabel, type StartHook } from "@/lib/start-hooks";
import { hookStatusOk, hooksCountLabel, isEmptyAnswer, shownHooks, type TurnHook, type TurnHooks } from "@/lib/turn-hooks";
import { ExpandCaret } from "@/components/ui/icons";
import { BoxAwareMarkdown } from "./BoxAwareMarkdown";

interface Props {
  text: string;
  /** What the line does not carry: the full path behind a file's name. */
  title?: string;
  /** On a turn's last line: the hooks that ran at its end. */
  hooks?: TurnHooks;
}

export function SystemTextMessage({ text, title, hooks }: Props) {
  // hooks that succeeded with nothing to say do not mark the line
  const loud = hooks ? shownHooks(hooks) : [];
  if (loud.length > 0) return <DoneLineWithHooks text={text} hooks={loud} />;
  if (title?.startsWith(PLUGIN_NOTICE_TITLE)) return <PluginNotices name={title.slice(PLUGIN_NOTICE_TITLE.length)} text={text} />;
  if (title === START_HOOKS_TITLE) return <StartHooks text={text} />;
  if (title === SLOW_HOOKS_TITLE) return <SlowHooks text={text} />;
  // a recap has its card over the message box
  if (title === RECAP_TITLE) return null;
  // columns a command printed keep their place, the /context grid's glyphs one cell each
  if (text.includes("\n")) return <pre className="lc-printed">{hasCellGlyphs(text) ? withCellGlyphs(text) : text}</pre>;
  return <DoneText text={text} title={title} />;
}

/** The tokens of a turn's last line (" · ↑4.2k ↓320"): in its tooltip, not in the line. */
const TOKENS = / · ((?:↑\S+)?\s?(?:↓\S+)?)(?= · |$)/;

/** A note; on a turn's last line "1 shell still running" opens what runs, while it still does (the pane carries
 *  `data-bg-running` then, and only then the words are a link). */
function DoneText({ text, title, children }: { text: string; title?: string; children?: ReactNode }) {
  const tokens = text.startsWith("✻ ") ? TOKENS.exec(text)?.[1] : undefined;
  const line = tokens ? text.replace(TOKENS, "") : text;
  const parts = splitStillRunning(line);
  return (
    <div className="lc-sysnote" data-testid="system-note" title={title ?? (tokens ? `Tokens: ${tokens}` : undefined)}>
      {parts ? (
        <>
          {parts[0]}
          <button type="button" className="lc-done-bg" data-testid="done-line-bg" title="What it runs and its output so far"
            onClick={(e) => e.currentTarget.dispatchEvent(new CustomEvent(OPEN_BACKGROUND_EVENT, { bubbles: true }))}>
            {parts[1]}
          </button>
          {parts[2]}
        </>
      ) : line}
      {children}
    </div>
  );
}

/** The notices one plugin printed in a row, signed by it, each line whole. */
function PluginNotices({ name, text }: { name: string; text: string }) {
  return (
    <div className="lc-signed" data-testid="plugin-notice">
      <div className="who" data-testid="plugin-notice-sender">{`The ${name} plugin`}</div>
      {text.split("\n").filter((l) => l.trim()).map((l, i) => (
        <div key={i} data-testid="plugin-notice-line"><BoxAwareMarkdown text={l} boxTestId="plugin-notice-table" /></div>
      ))}
    </div>
  );
}

/** One quiet line that opens its list. */
function FoldRow({ testId, title, words, children }: { testId: string; title: string; words: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div data-testid={testId}>
      <button type="button" className="lc-fold-row" data-testid={`${testId}-toggle`} aria-expanded={open} onClick={() => setOpen(!open)} title={title}>
        <ExpandCaret expanded={open} /> <span>{words}</span>
      </button>
      {open && <div className="lc-fold-list">{children}</div>}
    </div>
  );
}

/** What the start's hooks put into the model's context. */
function StartHooks({ text }: { text: string }) {
  let hooks: StartHook[] = [];
  try {
    const v = JSON.parse(text) as unknown;
    if (Array.isArray(v)) hooks = v as StartHook[];
  } catch {
    // a malformed record draws nothing
  }
  if (hooks.length === 0) return null;
  const total = hooks.reduce((n, h) => n + (h.chars || h.content.length), 0);
  return (
    <FoldRow testId="start-hooks" title="The text the session's start hooks put into the model's context. Claude Code's screen does not show it."
      words={<>Start hooks added context · {hooks.length} · {charsLabel(total)}</>}>
      {hooks.map((h, i) => (
        <div key={i} data-testid="start-hook">
          <div className="of">{h.name}{h.chars > h.content.length ? ` · first ${charsLabel(h.content.length)} of ${charsLabel(h.chars)}` : ""}</div>
          <pre className="lc-printed is-part">{h.content}</pre>
        </div>
      ))}
    </FoldRow>
  );
}

/** The start hooks Claude Code stopped at their time limit. */
function SlowHooks({ text }: { text: string }) {
  const hooks = slowHooksOf(text);
  const n = hooks.length;
  if (n === 0) return null;
  return (
    <FoldRow testId="slow-hooks" title="Claude Code stops a start hook at its time limit; the session starts without what it would have added."
      words={n === 1 ? "1 start hook was too slow and was skipped" : `${n} start hooks were too slow and were skipped`}>
      {hooks.map((h, i) => (
        <div key={i} className="of" data-testid="slow-hook" title={h.command || undefined}>
          <span className="name">{h.name}</span>
          {h.limitMs !== null && <span className="limit">limit {h.limitMs / 1000} s</span>}
        </div>
      ))}
    </FoldRow>
  );
}

/** A turn's last line with the hooks that ran at its end: the count opens what each answered. */
function DoneLineWithHooks({ text, hooks }: { text: string; hooks: TurnHook[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div data-testid="done-line-hooks">
      <DoneText text={text}>
        {" "}·{" "}
        <button type="button" className="link" data-testid="done-line-hooks-toggle" aria-expanded={open} onClick={() => setOpen(!open)}
          title={open ? "Hide what the hooks answered" : "The hooks that ran at the end of this turn - click to see what each answered"}>
          {hooksCountLabel(hooks.length)}
        </button>
      </DoneText>
      {open && (
        <div className="lc-fold-list">
          {hooks.map((h, i) => (
            <div key={i} data-testid="turn-hook">
              <div className="of">
                <span>end of turn</span>
                <span>{h.kind}</span>
                {h.status !== null && <span className={hookStatusOk(h.status) ? "ok" : "bad"}>{h.kind === "HTTP" ? h.status : `exit ${h.status}`}</span>}
                {h.ms !== null && <span>{h.ms} ms</span>}
              </div>
              <pre className="lc-printed is-part" data-testid="turn-hook-output">
                {h.output.trim() === "" ? <em>no output</em> : isEmptyAnswer(h.output) ? <>{h.output.trim()}{"  "}<em>empty answer</em></> : h.output}
              </pre>
              {h.stderr.trim() && <pre className="lc-printed is-part is-bad" data-testid="turn-hook-stderr">{h.stderr}</pre>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
