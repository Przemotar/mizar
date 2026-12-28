import { useEffect, useState } from "react";
import type { FeedbackTuiScreen } from "@/lib/pty-feedback-tui";
import { AskCard } from "./ask/AskCard";

// B117 (owner report 2026-10-12 00:00: "we have no UI for feedback") - Claude Code's `/feedback`
// as a card, the T1778 way: the same `AskCard` as the question and `/plugin` cards, the
// real TUI driven underneath by its own keys. Nothing is sent to Anthropic except by the one
// "Send" button on a draft's review - the same Enter Claude Code asks for - and a discard asks
// twice, because Claude Code's `d` deletes the draft at once.
// B149: the screens after "Continue" on a new report - how much history to attach, the summary
// with Submit / Change / Cancel, and the thank-you screen (open the GitHub issue, or close).

interface Props {
  screen: FeedbackTuiScreen;
  /** drafts: open the row at `pos` (a draft's review, or the new-feedback box); history: choose it. */
  onOpen: (pos: number) => void;
  /** drafts: discard the draft at `pos`; review: discard this draft. */
  onDiscard: (pos?: number) => void;
  /** review: Enter on "Send feedback"; confirm: Enter to submit; done: Enter to open the issue. */
  onSend: () => void;
  /** confirm: ← to change (back to the history choice). */
  onChange: () => void;
  /** new: type the text and continue. */
  onSubmitText: (text: string) => void;
  /** Esc: close the picker / review later / cancel the new report. */
  onBack: () => void;
}

const BACK_LABEL = {
  drafts: "Close (Esc)",
  review: "Later (Esc)",
  new: "Cancel (Esc)",
  history: "Cancel (Esc)",
  confirm: "Cancel (Esc)",
  done: "Close",
} as const;

const HEAD = {
  drafts: "Feedback drafts",
  review: "Feedback draft",
  new: "New feedback for Claude Code",
  history: "New feedback for Claude Code",
  confirm: "Send this report?",
  done: "Feedback",
} as const;

export function FeedbackTuiCard({ screen, onOpen, onDiscard, onSend, onChange, onSubmitText, onBack }: Props) {
  const [armed, setArmed] = useState<number | "review" | null>(null);
  const [text, setText] = useState("");
  // "Discard?" is about the draft it was pressed on: another screen starts over
  const shown = JSON.stringify([screen.kind, screen.kind === "review" ? screen.fields : screen.kind === "drafts" ? screen.rows.map((r) => r.label) : null]);
  useEffect(() => setArmed(null), [shown]);
  const discard = (key: number | "review") => {
    if (armed !== key) {
      setArmed(key);
      return;
    }
    setArmed(null);
    onDiscard(key === "review" ? undefined : key);
  };

  return (
    <AskCard kind="Notice" kindText={HEAD[screen.kind]} data-testid="feedback-tui-card" data-screen={screen.kind}>

      {screen.kind === "drafts" && (
        <div className="lc-ask-rows">
          {screen.rows.map((r, i) => (
            <div key={r.pos}>
              {r.group && r.group !== screen.rows[i - 1]?.group && !r.isNew && (
                <div className="lc-ask-keys" style={{ marginTop: i ? 6 : 0 }}>{r.group}</div>
              )}
              <div style={{ display: "flex", gap: 6, alignItems: "stretch" }}>
                <button
                  className="lc-ask-row"
                  data-testid="feedback-tui-row"
                  data-live={r.selected ? "1" : "0"}
                  onClick={() => onOpen(r.pos)}
                  title={r.isNew ? "Write a new report" : "Review this draft (nothing is sent yet)"}
                  style={{ flex: 1 }}
                >
                  <span>
                    {r.isNew ? "+ " : ""}
                    {r.label}
                    {r.meta && <span style={{ marginLeft: 8, color: "var(--fg-muted)" }}>{r.meta}</span>}
                  </span>
                </button>
                {!r.isNew && (
                  <button
                    className="lc-ask-btn is-quiet"
                    data-armed={armed === r.pos ? "1" : "0"}
                    data-testid="feedback-tui-discard-row"
                    onClick={() => discard(r.pos)}
                    title="Delete this draft (Claude Code's d)"
                    style={{ fontSize: 12, padding: "2px 10px", alignSelf: "center" }}
                  >
                    {armed === r.pos ? "Discard?" : "Discard"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {screen.kind === "review" && (
        <div className="lc-ask-body" data-testid="feedback-tui-review">
          <dl style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "2px 12px", margin: 0, fontSize: 12 }}>
            {screen.fields.map((f) => (
              <div key={f.name} style={{ display: "contents" }}>
                <dt style={{ color: "var(--fg-muted)" }}>{f.name}</dt>
                <dd style={{ margin: 0, wordBreak: "break-word" }}>{f.value || "-"}</dd>
              </div>
            ))}
          </dl>
          {screen.details && (
            <div
              data-testid="feedback-tui-details"
              style={{ marginTop: 8, maxHeight: 180, overflowY: "auto", whiteSpace: "pre-wrap", fontSize: 12, borderLeft: "2px solid var(--border)", paddingLeft: 8 }}
            >
              {screen.details}
            </div>
          )}
          {screen.notes.map((n) => (
            <div key={n} className="lc-ask-keys" style={{ marginTop: 6 }}>{n}</div>
          ))}
        </div>
      )}

      {screen.kind === "new" && (
        <div className="lc-ask-body">
          <div className="lc-ask-title">Describe the issue</div>
          <textarea
            data-testid="feedback-tui-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            placeholder="What happened, and what you expected"
            style={{ width: "100%", resize: "vertical", font: "inherit", fontSize: 13, padding: 8, borderRadius: 8, border: "1px solid var(--border)", background: "var(--bg-base, transparent)", color: "var(--fg-primary)" }}
          />
        </div>
      )}

      {screen.kind === "history" && (
        <div className="lc-ask-body">
          <div className="lc-ask-title">{screen.question}</div>
          <div className="lc-ask-rows">
            {screen.options.map((o) => (
              <button
                key={o.pos}
                className="lc-ask-row"
                data-testid="feedback-tui-choice"
                data-live={o.selected ? "1" : "0"}
                onClick={() => onOpen(o.pos)}
                title="Attach this much history (nothing is sent yet)"
              >
                <span>{o.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {screen.kind === "confirm" && (
        <div className="lc-ask-body" data-testid="feedback-tui-confirm">
          <div className="lc-ask-keys" style={{ marginBottom: 6 }}>{screen.title}</div>
          <dl style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "2px 12px", margin: 0, fontSize: 12 }}>
            {screen.items.map((f) => (
              <div key={f.name} style={{ display: "contents" }}>
                <dt style={{ color: "var(--fg-muted)" }}>{f.name}</dt>
                <dd style={{ margin: 0, wordBreak: "break-word", maxHeight: 120, overflowY: "auto" }}>{f.value || "-"}</dd>
              </div>
            ))}
          </dl>
          {screen.notes.map((n) => (
            <div key={n} className="lc-ask-keys" style={{ marginTop: 6 }}>{n}</div>
          ))}
        </div>
      )}

      {screen.kind === "done" && (
        <div className="lc-ask-body" data-testid="feedback-tui-done">
          <div className="lc-ask-title">{screen.title}</div>
          {screen.id && (
            <div style={{ fontSize: 12 }}>
              <span style={{ color: "var(--fg-muted)" }}>ID </span>
              <span style={{ fontFamily: "var(--font-mono)", userSelect: "all" }} data-testid="feedback-tui-id">{screen.id}</span>
            </div>
          )}
          {screen.notes.map((n) => (
            <div key={n} className="lc-ask-keys" style={{ marginTop: 6 }}>{n}</div>
          ))}
        </div>
      )}

      <div className="lc-ask-foot">
        {screen.kind === "confirm" && (
          <button className="lc-ask-btn" data-testid="feedback-tui-submit" onClick={onSend} title="Send this report to Anthropic (Enter)">
            Send to Anthropic
          </button>
        )}
        {screen.kind === "confirm" && (
          <button className="lc-ask-btn is-quiet" data-testid="feedback-tui-change" onClick={onChange} title="Back to the history choice (←)">
            Change
          </button>
        )}
        {screen.kind === "done" && screen.canOpenIssue && (
          <button className="lc-ask-btn" data-testid="feedback-tui-issue" onClick={onSend} title="Open a GitHub issue draft in the browser (Enter)">
            Open GitHub issue
          </button>
        )}
        {screen.kind === "review" && (
          <button
            className="lc-ask-btn"
            data-testid="feedback-tui-send"
            disabled={!screen.sendSelected}
            onClick={onSend}
            title={screen.sendSelected ? "Send this report to Anthropic (Enter)" : "Claude Code's caret is not on Send - answer it in the terminal"}
          >
            Send to Anthropic
          </button>
        )}
        {screen.kind === "review" && (
          <button
            className="lc-ask-btn is-quiet"
            data-armed={armed === "review" ? "1" : "0"}
            data-testid="feedback-tui-discard"
            onClick={() => discard("review")}
          >
            {armed === "review" ? "Discard?" : "Discard"}
          </button>
        )}
        {screen.kind === "new" && (
          <button
            className="lc-ask-btn"
            data-testid="feedback-tui-continue"
            disabled={!text.trim()}
            onClick={() => onSubmitText(text)}
            title="Hand the text to Claude Code (Enter to continue) - it is not sent yet"
          >
            Continue
          </button>
        )}
        <button
          className="lc-ask-btn is-quiet"
          
          data-testid="feedback-tui-back"
          onClick={onBack}
          style={screen.kind === "drafts" || screen.kind === "history" ? undefined : { marginLeft: "auto" }}
        >
          {BACK_LABEL[screen.kind]}
        </button>
      </div>
      {screen.kind === "drafts" && screen.note && (
        <div className="lc-ask-keys" data-testid="feedback-tui-note">{screen.note}</div>
      )}
    </AskCard>
  );
}
