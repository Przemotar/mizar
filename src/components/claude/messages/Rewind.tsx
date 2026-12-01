// B633 (his pick 2026-11-24, variant 1; the ratified mock) - "Rewind to here" on his
// message: the hover action beside his bubble, and the confirm card in place right under it with
// Conversation / Code / Both, what each takes away, and Claude Code's own /rewind behind the button.
// Keys while the card has focus: 1 2 3 pick, Enter rewinds, Esc backs out.

import { useEffect, useRef } from "react";
import { RotateCcw } from "lucide-react";
import type { RenderedMessage } from "@/lib/claude-session";
import { formatStamp } from "@/lib/turn-duration";
import { type RewindChoice, type RewindLoss } from "@/lib/rewind";
import { messageText } from "@/lib/mid-turn-queue";
import { runRewind, useRewindStore } from "@/lib/rewind-run";
import "./rewind.css";

export function RewindChip({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      className="lc-rw-chip"
      data-testid="rewind-chip"
      title="Rewind to here (Claude Code's own /rewind)"
      onClick={onOpen}
    >
      <RotateCcw size={13} aria-hidden />
      Rewind to here
    </button>
  );
}

const OPTIONS: { key: RewindChoice; label: string; desc: string }[] = [
  { key: "conversation", label: "Conversation", desc: "Cut the chat here; files stay as they are now" },
  { key: "code", label: "Code", desc: "Undo file changes; the chat stays" },
  { key: "both", label: "Both", desc: "Back to the moment before this message" },
];

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** The default choice: Both when there are file changes to undo, else the conversation alone. */
export function defaultRewindChoice(loss: RewindLoss): RewindChoice {
  return loss.edits > 0 ? "both" : "conversation";
}

interface CardProps {
  sessionId: string;
  msg: RenderedMessage;
  loss: RewindLoss;
  /** the newest message's time, for "(14:02 - 14:21)" */
  lastTs: number;
  sameAfter: number;
}

export function RewindCard({ sessionId, msg, loss, lastTs, sameAfter }: CardProps) {
  const st = useRewindStore((s) => s.bySession[sessionId]);
  const { choose, close, set } = useRewindStore.getState();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  if (!st) return null;
  const c = st.choice;
  const conv = c !== "code";
  const code = c !== "conversation";
  const from = formatStamp(msg.timestamp) ?? "";
  const to = formatStamp(lastTs) ?? "";
  const running = st.phase === "running";
  const codeOk = loss.edits > 0;
  const go = () => {
    if (running) return;
    set(sessionId, { phase: "running", error: null });
    void runRewind(sessionId, msg.id, { words: messageText(msg).trim(), sameAfter }, c).then(
      (r) => (r.ok ? close(sessionId) : set(sessionId, { phase: "confirm", error: r.reason })),
      (e: unknown) => set(sessionId, { phase: "confirm", error: String(e) }),
    );
  };
  const label = c === "both" ? "Rewind both" : c === "conversation" ? "Rewind conversation" : "Restore code";
  return (
    <div
      ref={ref}
      className="lc-rw-card"
      role="dialog"
      aria-label="Rewind"
      data-testid="rewind-card"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (["1", "2", "3"].includes(e.key)) {
          const o = OPTIONS[Number(e.key) - 1]!;
          if (o.key === "conversation" || codeOk) choose(sessionId, o.key);
          e.preventDefault();
        } else if (e.key === "Enter") {
          e.preventDefault();
          go();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (!running) close(sessionId);
        }
      }}
    >
      <div className="lc-rw-head">
        <span className="t">Rewind</span>
        <span>to your message · {from}</span>
        <span className="fill" />
        <kbd className="lc-kbd">Esc</kbd>
      </div>
      <div className="lc-rw-opts" role="radiogroup" aria-label="What to rewind">
        {OPTIONS.map((o, n) => {
          const disabled = o.key !== "conversation" && !codeOk;
          return (
            <button
              key={o.key}
              type="button"
              role="radio"
              className="lc-rw-opt"
              data-testid={`rewind-opt-${o.key}`}
              aria-checked={c === o.key}
              disabled={disabled || running}
              title={disabled ? "No file changes after this message: Claude Code has no code to restore." : undefined}
              onClick={() => choose(sessionId, o.key)}
            >
              <span className="mark" aria-hidden />
              <span>
                <span className="ol">
                  {o.label} <kbd className="lc-kbd">{n + 1}</kbd>
                </span>
                <span className="od">{o.desc}</span>
              </span>
            </button>
          );
        })}
      </div>
      <ul className="lc-rw-loss" data-testid="rewind-loss">
        {conv ? (
          <li className="lose">
            <span className="b">−</span>
            <span>
              <b>{plural(loss.turns, "turn")}</b> leave{loss.turns === 1 ? "s" : ""} the conversation ({from}
              {loss.turns > 1 && to ? ` – ${to}` : ""})
            </span>
          </li>
        ) : (
          <li className="keep">
            <span className="b">·</span>
            <span>The conversation stays as it is</span>
          </li>
        )}
        {code ? (
          loss.edits ? (
            <li className="lose">
              <span className="b">−</span>
              <span>
                <b>{plural(loss.edits, "file change")}</b> in {plural(loss.files.length, "file")} undone{" "}
                <span className="lc-rw-files">
                  {loss.files.map((f) => (
                    <span key={f} title={f}>{f.replace(/^.*[\\/]/, "")}</span>
                  ))}
                </span>
              </span>
            </li>
          ) : (
            <li className="keep">
              <span className="b">·</span>
              <span>No file changes after this message</span>
            </li>
          )
        ) : (
          <li className="keep">
            <span className="b">·</span>
            <span>Files stay as they are now{loss.edits ? ` (${plural(loss.edits, "change")} kept)` : ""}</span>
          </li>
        )}
        {code && loss.shells.length > 0 && (
          <li className="warn">
            <span className="b">!</span>
            <span>
              {loss.shells.length === 1 ? "1 shell command is" : `${loss.shells.length} shell commands are`} not undone by Claude Code:{" "}
              <code>{loss.shells[0]}</code>
            </span>
          </li>
        )}
        {conv && (
          <li>
            <span className="b">↩</span>
            <span>Your {from} message goes back into the composer</span>
          </li>
        )}
      </ul>
      {st.error && (
        <p className="lc-rw-error" role="alert" data-testid="rewind-error">
          {st.error}
        </p>
      )}
      <div className="lc-rw-foot">
        <span className="hint">Runs Claude Code&apos;s own /rewind</span>
        <button type="button" className="btn-ghost" disabled={running} onClick={() => close(sessionId)}>
          Cancel
        </button>
        <button type="button" className="btn-accent" data-testid="rewind-go" disabled={running} onClick={go}>
          {running ? "Rewinding…" : label}
          {!running && <kbd className="lc-kbd lc-rw-kbd">Enter</kbd>}
        </button>
      </div>
    </div>
  );
}
