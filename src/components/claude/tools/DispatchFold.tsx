// s836 point R (owner, 22:05) - a message to a worker, and the dispatch of one, read like the
// thinking fold: a header that says WHO, the first line or two of what was actually said, and the
// whole text one click away.
//
// What he saw collapsed: `Used -> Message to agent(<summary> -> <name>) -> message (1009 chars) ->
// Message queued...` - a key, a character count and a delivery blurb, with the CONTENT invisible.
// The brief a worker was dispatched with, and the message it was sent mid-run, are the two things
// that explain what it then did; a character count explains nothing.
//
// One component, two headers (a message and a spawn are the same act at two moments), so the two
// cards cannot drift apart.

import { useState, type ReactNode } from "react";
import { Markdown } from "../Markdown";

/** How much of the text the collapsed row shows (the owner's ~120 characters). */
export const DISPATCH_PREVIEW_CHARS = 120;

export function dispatchPreview(body: string, limit = DISPATCH_PREVIEW_CHARS): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit).trimEnd()}…`;
}

interface Props {
  /** An arrow icon: ArrowRight for a message, ArrowUpRight for a spawn. */
  icon: ReactNode;
  /** "Message to" / "Spawned". */
  lead: string;
  /** The tray's own name for the worker: kind + task description. NEVER a raw agent id. */
  who: string;
  /** What the line cannot hold: the full id, the model, the dispatch detail. */
  whoTitle: string;
  /** The message, or the brief. */
  body: string;
  /** One line under the fold: "queued - delivered at next tool round" / "delivered" / the error. */
  status?: string | null;
  statusIsError?: boolean;
}

export function DispatchFold({ icon, lead, who, whoTitle, body, status, statusIsError }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <div data-testid="dispatch-fold" style={{ margin: "2px 0" }}>
      <button
        type="button"
        data-testid="dispatch-fold-toggle"
        onClick={() => setOpen((v) => !v)}
        style={{
          all: "unset",
          cursor: "pointer",
          display: "flex",
          alignItems: "baseline",
          gap: 8,
          width: "100%",
          fontSize: 12,
        }}
      >
        <span data-testid="dispatch-fold-header" style={{ flexShrink: 0, color: "var(--fg-secondary)" }}>
          <span style={{ display: "inline-flex", verticalAlign: "-2px" }}>{icon}</span> {lead}{" "}
          <span data-testid="dispatch-fold-who" title={whoTitle} style={{ color: "var(--fg-primary)" }}>
            {who}
          </span>
        </span>
        {!open && body && (
          <span
            data-testid="dispatch-fold-preview"
            style={{
              color: "var(--fg-muted)",
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {dispatchPreview(body)}
          </span>
        )}
      </button>
      {open && body && (
        <div
          data-testid="dispatch-fold-body"
          style={{
            margin: "4px 0 0 14px",
            paddingLeft: 8,
            borderLeft: "1px solid var(--border)",
            fontSize: 12,
            color: "var(--fg-secondary)",
            maxHeight: 360,
            overflow: "auto",
          }}
        >
          <Markdown>{body}</Markdown>
        </div>
      )}
      {status && (
        <div
          data-testid="dispatch-fold-status"
          style={{
            margin: "2px 0 0 14px",
            fontSize: 11,
            color: statusIsError ? "var(--color-red-600)" : "var(--fg-muted)",
          }}
        >
          {status}
        </div>
      )}
    </div>
  );
}
