// T569 #2 session 226: skill body preview surfaces. Chip click → SkillPreviewPanel (right
// pane, sister FileDrawer/Notes); ⛶ → SkillPopupModal (centered overlay, Esc
// closes). Reuses the app Markdown renderer for consistent formatting. Body NO LONGER
// renders inline as a full message (was a giant UserTextMessage filling the window).

import { useEffect, useMemo, useRef, useState } from "react";
import { useModalLayer } from "@/components/ui/Dialog";
import { Copy, Maximize2, Puzzle, X } from "lucide-react";
import { useCopied } from "@/lib/use-copied";
import { CopySwap } from "@/components/ui/CopySwap";
import { Markdown } from "../claude/Markdown";
import { Dialog } from "../ui/Dialog";
import { Z } from "@/lib/z-layers";

export interface SkillPreviewData {
  name: string;
  body: string;
  /**
   * T1760 (card L18 point 3): a DEBUG document - an instruction file, the skills listing, the
   * system prompt as sent, a reminder. It opens in the same side panel, with Rendered/Raw, a
   * search field and the fullscreen reader; and its Rendered view keeps `<system-reminder>` and
   * friends, because a debug reader exists to see them.
   */
  debug?: boolean;
  /** One line under the name: the family, the size, where the number came from. */
  subtitle?: string;
}

/** How many matches the search field found, and the text with each one wrapped for the Raw view. */
export function countMatches(body: string, query: string): number {
  if (!query) return 0;
  let n = 0;
  let from = 0;
  const hay = body.toLowerCase();
  const needle = query.toLowerCase();
  for (;;) {
    const i = hay.indexOf(needle, from);
    if (i < 0) return n;
    n += 1;
    from = i + needle.length;
  }
}

/** The Raw view with every match wrapped in a <mark>, as a list of React-ready segments. */
export function splitOnMatches(body: string, query: string): { text: string; hit: boolean }[] {
  if (!query) return [{ text: body, hit: false }];
  const out: { text: string; hit: boolean }[] = [];
  const hay = body.toLowerCase();
  const needle = query.toLowerCase();
  let from = 0;
  for (;;) {
    const i = hay.indexOf(needle, from);
    if (i < 0) {
      out.push({ text: body.slice(from), hit: false });
      return out;
    }
    if (i > from) out.push({ text: body.slice(from, i), hit: false });
    out.push({ text: body.slice(i, i + needle.length), hit: true });
    from = i + needle.length;
  }
}


function Header({
  name,
  onClose,
  subtitle,
  badge = "SKILL.md",
  controls,
}: {
  name: string;
  onClose: () => void;
  subtitle?: string;
  badge?: string;
  controls?: React.ReactNode;
}) {
  return (
    <div className="lc-reader-head">
      <Puzzle size={14} aria-hidden className="icon" />
      {/* R53: the name identifies what is open, so the meta beside it yields first;
          with `flex: 1` (basis 0) the name got only what the full-width meta left - "50 ski…". The
          name keeps its width up to 70 % of the row; the meta takes the rest and ellipsises. */}
      <span
        data-testid="reader-name"
        title={name}
        className={`name is-skill${subtitle ? " has-sub" : ""}`}
      >
        {name}
      </span>
      {subtitle && (
        <span
          data-testid="reader-subtitle"
          title={subtitle}
          className="sub"
        >
          {subtitle}
        </span>
      )}
      {controls}
      {badge && <span className="badge">{badge}</span>}
      <button type="button" className="lc-icon-btn is-sm" onClick={onClose} aria-label="Close skill preview" title="Close (Esc)">
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}

export function SkillPreviewPanel({ data, onClose }: { data: SkillPreviewData; onClose: () => void }) {
  if (data.debug) return <DebugDocPanel data={data} onClose={onClose} />;
  return (
    <div className="lc-reader">
      <Header name={data.name} onClose={onClose} />
      <div style={{ flex: 1, overflowY: "auto", padding: "12px 16px" }}>
        <Markdown>{data.body}</Markdown>
      </div>
    </div>
  );
}

type DocView = "rendered" | "raw";

/** Rendered | Raw + a search box - shared by the side panel and the fullscreen reader. */
function DocControls({
  view,
  setView,
  query,
  setQuery,
  matches,
}: {
  view: DocView;
  setView: (v: DocView) => void;
  query: string;
  setQuery: (q: string) => void;
  matches: number;
}) {
  return (
    <>
      <div
        role="group"
        aria-label="Document view"
        className="lc-seg"
      >
        <button type="button" data-testid="doc-view-rendered" aria-pressed={view === "rendered"} onClick={() => setView("rendered")}>
          Rendered
        </button>
        <button type="button" data-testid="doc-view-raw" aria-pressed={view === "raw"} onClick={() => setView("raw")}>
          Raw
        </button>
      </div>
      <input
        data-testid="doc-search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="search…"
        aria-label="Search this document"
        style={{
          width: 150,
          background: "var(--bg-base)",
          border: "1px solid var(--border)",
          borderRadius: 5,
          color: "var(--fg-primary)",
          padding: "1px 6px",
          fontSize: 11,
        }}
      />
      {query && (
        <span data-testid="doc-matches" style={{ fontSize: 11, color: "var(--fg-muted)", whiteSpace: "nowrap" }}>
          {matches} {matches === 1 ? "match" : "matches"}
          {view === "rendered" && matches > 0 ? " - highlighted in Raw" : ""}
        </span>
      )}
    </>
  );
}

function RawBody({ body, query }: { body: string; query: string }) {
  const parts = useMemo(() => splitOnMatches(body, query), [body, query]);
  return (
    <pre
      data-testid="doc-raw"
      style={{
        margin: 0,
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        fontFamily: "var(--font-mono)",
        fontSize: 12,
        lineHeight: 1.55,
        color: "var(--fg-secondary)",
      }}
    >
      {parts.map((p, i) =>
        p.hit ? (
          <mark key={i} style={{ background: "var(--chip-on)", color: "var(--bg-base)" }}>
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </pre>
  );
}

/**
 * T1760 point 3 - the DEBUG document surface: the launcher's existing side panel, plus what a
 * debug reader needs. Rendered uses the app's real Markdown renderer with `keepPromptTags`, so
 * `<system-reminder>` stays on screen; Raw is the exact stored string, with the search hits marked.
 */
export function DebugDocPanel({ data, onClose }: { data: SkillPreviewData; onClose: () => void }) {
  const bodyCopy = useCopied(); // B183 (12): the icon turns into a popping check
  const [view, setView] = useState<DocView>("rendered");
  const [query, setQuery] = useState("");
  const [reader, setReader] = useState(false);
  const matches = useMemo(() => countMatches(data.body, query), [data.body, query]);
  return (
    <div
      data-testid="debug-doc-panel"
      className="lc-reader"
    >
      {/* Two rows, not one: in a 400 px side panel a single row pushed Rendered/Raw and the search
          box off the right edge (measured in the s845 render-audit shot 42). The identity line
          wraps nothing; the controls get their own row and always fit. */}
      <Header name={data.name} onClose={onClose} subtitle={data.subtitle} badge="" />
      <div className="lc-reader-tools">
        <DocControls view={view} setView={setView} query={query} setQuery={setQuery} matches={matches} />
        <button
          type="button"
          data-testid="doc-copy"
          onClick={() => void navigator.clipboard.writeText(data.body).then(bodyCopy.flash, () => {})}
          title="Copy the raw text"
          aria-label="Copy the raw text"
          className="lc-icon-btn is-sm"
        >
          <CopySwap copied={bodyCopy.copied} swapClass={bodyCopy.swapClass} iconOnly size={12} idle={<Copy size={12} />} />
        </button>
        <button
          type="button"
          data-testid="doc-reader-open"
          onClick={() => setReader(true)}
          title="Open the fullscreen reader (Esc closes it)"
          aria-label="Open the fullscreen reader"
          className="lc-icon-btn is-sm"
        >
          <Maximize2 size={12} />
        </button>
      </div>
      <div style={{ flex: 1, overflowY: "auto", padding: "12px 16px", userSelect: "text", WebkitUserSelect: "text" }}>
        {view === "rendered" ? <Markdown keepPromptTags>{data.body}</Markdown> : <RawBody body={data.body} query={query} />}
      </div>
      {reader && <DebugReaderOverlay data={data} onClose={() => setReader(false)} />}
    </div>
  );
}

/**
 * The reader (v12): a full-window overlay, one 760 px column at 15 px / 1.65, the same
 * Rendered/Raw + search moved into its bar, Esc closes.
 */
export function DebugReaderOverlay({ data, onClose }: { data: SkillPreviewData; onClose: () => void }) {
  const bodyCopy = useCopied(); // B183 (12): the icon turns into a popping check
  const [view, setView] = useState<DocView>("rendered");
  const [query, setQuery] = useState("");
  const matches = useMemo(() => countMatches(data.body, query), [data.body, query]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    // R03: capture phase, so this overlay's Esc is handled before a pane's interrupt listener.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  // R12: modal layer - focus moves in, Tab stays in, focus returns on close; counted by anyDialogOpen.
  const layerRef = useRef<HTMLDivElement | null>(null);
  useModalLayer(layerRef);
  return (
    <div
      data-testid="debug-reader"
      ref={layerRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Reader: ${data.name}`}
      className="lc-reader-full"
      style={{ zIndex: Z.overlay }}
    >
      <div className="lc-reader-head is-full">
        <span className="label-eyebrow">Reader</span>
        <span className="name">{data.name}</span>
        {data.subtitle && (
          <span title={data.subtitle} className="sub">
            {data.subtitle}
          </span>
        )}
        <span className="fill" />
        <DocControls view={view} setView={setView} query={query} setQuery={setQuery} matches={matches} />
        <button
          type="button"
          data-testid="doc-copy-reader"
          onClick={() => void navigator.clipboard.writeText(data.body).then(bodyCopy.flash, () => {})}
          title="Copy the raw text"
          aria-label="Copy the raw text"
          className="lc-icon-btn is-sm"
        >
          <CopySwap copied={bodyCopy.copied} swapClass={bodyCopy.swapClass} iconOnly size={12} idle={<Copy size={12} />} />
        </button>
        <button
          type="button"
          data-testid="doc-reader-close"
          onClick={onClose}
          title="Close (Esc)"
          aria-label="Close the reader"
          className="btn-ghost is-sm lc-reader-esc"
        >
          <X size={12} aria-hidden /> Esc
        </button>
      </div>
      <div style={{ flex: 1, overflowY: "auto", userSelect: "text", WebkitUserSelect: "text" }}>
        <div style={{ maxWidth: 760, margin: "24px auto 80px", padding: "0 24px", fontSize: 15, lineHeight: 1.65 }}>
          {view === "rendered" ? <Markdown keepPromptTags>{data.body}</Markdown> : <RawBody body={data.body} query={query} />}
        </div>
      </div>
    </div>
  );
}

export function SkillPopupModal({ data, onClose }: { data: SkillPreviewData; onClose: () => void }) {
  // T1792: Esc, the backdrop, aria-modal and the focus trap belong to the shell now.
  return (
    <Dialog
      onClose={onClose}
      ariaLabel={`Preview of skill ${data.name}`}
      panelClassName="lc-dialog lc-skill-dialog"
    >
      <Header name={data.name} onClose={onClose} />
      <div style={{ flex: 1, overflowY: "auto", padding: "16px 20px" }}>
        <Markdown>{data.body}</Markdown>
      </div>
    </Dialog>
  );
}
