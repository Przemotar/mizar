// T350 session 123: Read-only resume viewer.
// Renders the JSONL transcript of a previous session in a modal (Markdown) without
// spawning an xterm. The point: the user sees what was there BEFORE deciding whether to
// resume. Addresses the "resume opens fresh-looking" gap (session 122 handoff).
//
// UX: clicking "Preview" in ResumeModal opens the ResumeViewer beside it (overlay).
// Esc closes it. The "Resume now" button = the standard spawn path with --resume.

import { useEffect, useState } from "react";
import { readResumeTranscript, type TranscriptMessage, type TranscriptBlock } from "@/lib/tauri";
import { isNarrationSignature } from "@/lib/thinking-narration";
import { Markdown } from "../claude/Markdown";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";

/** The argument that says what a tool call does (the command, the file, the pattern, the URL);
 *  `null` when the input carries none of them. */
export function toolPrimaryArg(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  for (const k of ["command", "file_path", "path", "pattern", "url", "query", "description", "prompt"]) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** Render a block as Markdown text (simplified — the viewer has no full ToolWidget,
 *  it is a side-quest preview. For the full rendering the user clicks "Resume now" → spawns a pane). */
export function blockAsMarkdown(blk: TranscriptBlock): string {
  if (blk.kind === "text" && blk.text) return blk.text;
  if (blk.kind === "thinking" && blk.text) {
    // T1797: an Opus 5.5 progress note is a message, not a thought.
    return isNarrationSignature(blk.signature) ? blk.text : `_(thinking)_\n\n${blk.text}`;
  }
  if (blk.kind === "tool_use") {
    const name = blk.tool_name ?? "?";
    // Visual audit r2 R5 (s852): a tool call read as `Bash → {"command":"find …","description":…}`.
    // The one argument that says what the call does comes first; JSON only when none is known.
    const primary = toolPrimaryArg(blk.tool_input);
    if (primary) return `\`${name}\` \`${primary.slice(0, 280).replace(/\n/g, " ").replace(/`/g, "'")}\``;
    const input = blk.tool_input ? JSON.stringify(blk.tool_input).slice(0, 280) : "";
    return `\`${name}\` → \`${input}\``;
  }
  if (blk.kind === "tool_result") {
    const content = blk.tool_result_content ?? "";
    return `\`\`\`\n${content.slice(0, 800)}${content.length > 800 ? "…" : ""}\n\`\`\``;
  }
  return "";
}

interface Props {
  workingDir: string;
  uuid: string;
  agentLabel: string;
  /** Optional: when set, "Resume now" delegates to the parent (closes the viewer + ResumeModal). */
  onResume?: (uuid: string) => void;
  onClose: () => void;
}

export function formatRole(role: string): { label: string; color: string } {
  switch (role) {
    case "user":
      return { label: "You", color: "var(--fg-primary)" };
    case "assistant":
      return { label: "Claude", color: "var(--fg-primary)" };
    case "system":
      return { label: "system", color: "var(--fg-muted)" };
    default:
      return { label: role, color: "var(--fg-muted)" };
  }
}

export function formatTimestamp(ts: string | null): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("pl-PL", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// s398 perf (T757): the preview modal renders every message card (Markdown) with NO
// virtualization — a big session (1766 msgs) would freeze it open, the same class as the s387
// StreamView fix (which missed this path). Fetch only the newest N via the tail param; full
// history is one click away. A preview is "what was this session last doing", so recent-first.
const PREVIEW_CAP = 200;

export function ResumeViewer({ workingDir, uuid, agentLabel, onResume, onClose }: Props) {
  const [messages, setMessages] = useState<TranscriptMessage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // s398: true when the backend tail-trimmed → older messages exist on disk, behind a button.
  const [parseCapped, setParseCapped] = useState(false);
  const [loadingFull, setLoadingFull] = useState(false);

  useEffect(() => {
    setLoading(true);
    setError(null);
    setParseCapped(false);
    readResumeTranscript(workingDir, uuid, PREVIEW_CAP)
      .then((msgs) => {
        setMessages(msgs);
        setParseCapped(msgs.length >= PREVIEW_CAP);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [workingDir, uuid]);

  const loadFull = () => {
    if (loadingFull) return;
    setLoadingFull(true);
    readResumeTranscript(workingDir, uuid)
      .then((msgs) => { setMessages(msgs); setParseCapped(false); })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoadingFull(false));
  };

  // Visual audit r2 R4 (s852): the Dialog shell - it layers above the Resume dialog it is opened
  // from and, being the topmost dialog, is the only one an Esc closes (a window listener here used
  // to close the Resume dialog underneath too).
  // B171: the shell's head (title, a meta line of data, Resume now as the neutral primary, close) and
  // footer; the transcript and its messages are .lc-rv-* classes. "Read-only" is said once, in the
  // footer (it was a chip in the head too).
  const meta = `${agentLabel} · ${uuid.slice(0, 8)}…${messages ? ` · ${messages.length} ${messages.length === 1 ? "message" : "messages"}` : ""}`;
  return (
    <Dialog
      onClose={onClose}
      ariaLabel="Session preview"
      panelTestId="resume-viewer"
      panelStyle={{ width: "min(880px, 92vw)", maxWidth: "92vw", height: "min(720px, 88vh)", maxHeight: "88vh" }}
    >
      <DialogHeader
        title="Session preview"
        meta={meta}
        onClose={onClose}
        closeLabel="Close the preview"
        actions={
          onResume && (
            <button
              type="button"
              className="btn-primary"
              onClick={() => onResume(uuid)}
              title="Resume this session in a new pane (starts Claude Code with --resume)"
            >
              Resume now
            </button>
          )
        }
      />

      <div className="lc-rv-body">
        {loading && <div className="lc-resume-msg">Loading transcript…</div>}
        {error && <div className="lc-resume-msg is-error">{error}</div>}
        {!loading && !error && messages && messages.length === 0 && (
          <div className="lc-resume-msg">
            The file exists but the parser found no messages in a supported
            shape. Try resuming — claude --resume should read the file
            normally.
          </div>
        )}
        {!loading && !error && messages && messages.length > 0 && (
          <div className="lc-rv-list">
            {/* s398: session longer than the preview cap — older messages on disk, one click away. */}
            {parseCapped && (
              <button
                type="button"
                className="btn-ghost"
                onClick={loadFull}
                disabled={loadingFull}
                title="The preview shows the newest messages (fast open). Click to fetch the full history."
              >
                {loadingFull ? "Loading full history…" : "Load full history (older messages)"}
              </button>
            )}
            {messages.map((msg, idx) => {
              const role = formatRole(msg.role);
              const tsLabel = formatTimestamp(msg.timestamp);
              return (
                <article
                  // s545: stable-ish key (role+timestamp+idx) instead of bare idx — "Load full
                  // history" REPLACES the tail-200 array with the full history, so bare-idx keys
                  // made React mutate the existing 200 DOM nodes with different messages.
                  key={`${msg.role}-${msg.timestamp ?? ""}-${idx}`}
                  className="lc-rv-msg"
                  style={{ borderLeftColor: role.color }}
                >
                  <header>
                    <span className="role" style={{ color: role.color }}>
                      {role.label}
                    </span>
                    {tsLabel && <span>{tsLabel}</span>}
                  </header>
                  <div className="text">
                    <Markdown>{msg.blocks.map(blockAsMarkdown).filter(Boolean).join("\n\n")}</Markdown>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      <footer className="lc-dialog-foot">
        <span className="grow">Read-only — click "Resume now" to continue in a new pane</span>
        <span>Esc closes</span>
      </footer>
    </Dialog>
  );
}
