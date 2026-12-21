// C2 (the maintainer's pick A, 2026-12-20, docs/redesign/c2): every message that waits is one line of ONE
// list above the composer - a mark, its text, and when it goes. The actions take the place of the
// "when" on hover or keyboard focus (pick D of 2026-11-20, carried to every kind); a click on the text
// shows all of it, with Copy (B251); in a narrow pane only that click brings the actions, which would
// leave the text no room (B873). Claude Code's queue first, then what Mizar holds, then parked.
// Who holds it stands in the mark's tooltip: it changes nothing he has to do.

import { useState, type ReactNode } from "react";
import { ArrowDownToLine, Hourglass, Pause } from "lucide-react";

const MARKS = {
  cc: { Icon: ArrowDownToLine, name: "In Claude Code's queue" },
  held: { Icon: Hourglass, name: "Held" },
  parked: { Icon: Pause, name: "Parked" },
} as const;

export function WaitRow({
  kind,
  text,
  when,
  why,
  chip,
  children,
  testId,
  arrived = false,
  noText = false,
}: {
  kind: keyof typeof MARKS;
  text: string;
  /** When it goes, in two or three words. */
  when: string;
  /** The whole sentence, in the mark's and the "when"'s tooltip. */
  why: string;
  chip?: ReactNode;
  /** Its actions (buttons). */
  children: ReactNode;
  testId: string;
  /** B183 (5): it came just now - it rises in like a sent row does. */
  arrived?: boolean;
  /** `text` only stands in for a message of pictures alone: there is nothing to copy. */
  noText?: boolean;
}) {
  const { Icon, name } = MARKS[kind];
  const [full, setFull] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
      })
      .catch(() => {});
  };
  return (
    <li className={`lc-wait-row${arrived ? " lc-tray-arrive" : ""}`} data-testid={testId} data-kind={kind} data-full={full ? "1" : undefined}>
      <span className="lc-wait-mark" title={why}>
        <Icon size={14} role="img" aria-label={name} fill={kind === "parked" ? "currentColor" : "none"} />
      </span>
      <span
        className="lc-wait-text"
        title={full ? undefined : "Show the whole message"}
        data-testid="tray-item-text"
        data-full={full ? "1" : undefined}
        role="button"
        tabIndex={0}
        aria-expanded={full}
        onClick={() => {
          // a selection made inside the opened text is not a click that folds it
          if (!full || !window.getSelection()?.toString()) setFull((v) => !v);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          setFull((v) => !v);
        }}
      >
        {text}
      </span>
      {chip}
      <span className="lc-wait-end">
        <span className="lc-wait-when" title={why}>{when}</span>
        <span className="lc-wait-acts">
          {full && !noText && (
            <button type="button" data-testid="tray-copy" title="Copy the message's text" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </button>
          )}
          {children}
        </span>
      </span>
    </li>
  );
}
