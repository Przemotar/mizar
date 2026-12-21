// T350 session 123: Cross-pane search overlay (Ctrl+Shift+F).
//
// The user types a query → live search over ~/.claude/projects/*/sessions/*.jsonl.
// Backend (Rust search_sessions) linear-scan, typing debounced by 250ms.
// Per-agent filter. A result:
//   - Enter / click = opens the ResumeViewer (read-only, no pane spawned)
//   - Cmd+Enter = spawns a new pane with --resume <uuid> (interactive)
//   - Esc = close
//
// Highlight markers `<<match>>` come from the backend — the UI parses them and wraps in <mark>.

import { useEffect, useMemo, useRef, useState } from "react";
import { useModalLayer } from "@/components/ui/Dialog";
import { Search as SearchIcon } from "lucide-react";
import { searchSessions, type SearchHit } from "@/lib/tauri";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";
import { ResumeViewer } from "../session/ResumeViewer";
import { Z } from "@/lib/z-layers";
import { Kbd } from "../ui/Kbd";
import { clockOf } from "@/lib/session-changes";

interface Props {
  open: boolean;
  onClose: () => void;
}

const DEBOUNCE_MS = 250;

export function formatMtime(secs: number): string {
  if (!secs) return "—";
  const d = new Date(secs * 1000);
  const now = Date.now();
  const ageMs = now - d.getTime();
  const ageDays = ageMs / (1000 * 60 * 60 * 24);
  if (ageDays < 1) {
    return clockOf(d.getTime());
  }
  if (ageDays < 7) {
    // B712: the app is English; the weekday was Polish ("pon., 14:20")
    return `${d.toLocaleDateString("en-US", { weekday: "short" })} ${clockOf(d.getTime())}`;
  }
  return d.toLocaleDateString("pl-PL", { month: "2-digit", day: "2-digit" });
}

export function parseSnippet(snippet: string): Array<{ text: string; highlight: boolean }> {
  // The backend returns `...before<<match>>after...`. We parse it into segments.
  const parts: Array<{ text: string; highlight: boolean }> = [];
  let remaining = snippet;
  while (remaining.length > 0) {
    const startIdx = remaining.indexOf("<<");
    if (startIdx === -1) {
      parts.push({ text: remaining, highlight: false });
      break;
    }
    if (startIdx > 0) {
      parts.push({ text: remaining.slice(0, startIdx), highlight: false });
    }
    const endIdx = remaining.indexOf(">>", startIdx + 2);
    if (endIdx === -1) {
      // No closing marker found — show the rest without a highlight
      parts.push({ text: remaining.slice(startIdx), highlight: false });
      break;
    }
    parts.push({ text: remaining.slice(startIdx + 2, endIdx), highlight: true });
    remaining = remaining.slice(endIdx + 2);
  }
  return parts;
}

export function CrossPaneSearch({ open, onClose }: Props) {
  const agents = useAgentsStore((s) => s.agents);
  const openTab = useTabsStore((s) => s.openTab);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [agentFilter, setAgentFilter] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [previewHit, setPreviewHit] = useState<SearchHit | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Debounce typing
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query]);

  // Auto-focus input on open
  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
      setSelectedIdx(0);
    }
  }, [open]);

  // Reset on close
  useEffect(() => {
    if (!open) {
      setQuery("");
      setDebouncedQuery("");
      setHits(null);
      setError(null);
      setPreviewHit(null);
      setSelectedIdx(0);
    }
  }, [open]);

  // Run search on debouncedQuery / agentFilter change
  useEffect(() => {
    if (!open) return;
    if (debouncedQuery.trim().length < 2) {
      setHits(null);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    let cancelled = false;
    searchSessions(debouncedQuery, agentFilter)
      .then((h) => {
        if (cancelled) return;
        setHits(h);
        setSelectedIdx(0);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, agentFilter, open]);

  const agentLabel = useMemo(
    () => (id: string) => agents.find((a) => a.id === id)?.label ?? id,
    [agents],
  );

  // Keyboard: ↑↓ navigate, Enter = preview, Cmd+Enter = spawn, Esc = close
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (previewHit) {
          // Esc closes only the preview, not the whole overlay (the preview manages its own Esc)
          return;
        }
        e.preventDefault();
        onClose();
        return;
      }
      if (!hits || hits.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => Math.min(hits.length - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        const hit = hits[selectedIdx];
        if (!hit) return;
        if (e.metaKey || e.ctrlKey) {
          // Spawn z --resume (interactive)
          void openTab(hit.agent_id, agentLabel(hit.agent_id), { resume_uuid: hit.uuid });
          onClose();
        } else {
          // Preview (read-only)
          setPreviewHit(hit);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, hits, selectedIdx, previewHit, onClose, openTab, agentLabel]);

  // R12: modal layer - focus moves in, Tab stays in, focus returns on close; counted by anyDialogOpen.
  const layerRef = useRef<HTMLDivElement | null>(null);
  useModalLayer(layerRef, open);
  if (!open) return null;

  // B171 (the A4 look): the palette's shell - `.lc-scrim` + `.lc-dialog`, the 44 px search head,
  // palette-style rows, the key hints in the foot. It keeps the overlay layer it had (Z.overlay).
  return (
    <>
      <div className="lc-scrim" onClick={onClose} style={{ zIndex: Z.overlay }}>
        <div
          ref={layerRef} role="dialog" aria-modal="true" aria-label="Search sessions" tabIndex={-1}
          className="lc-dialog"
          onClick={(e) => e.stopPropagation()}
          style={{ width: 720, maxHeight: "72vh" }}
        >
          <div className="lc-dialog-head">
            <SearchIcon size={14} />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search session history…  (min 2 characters)"
              className="lc-palette-input"
            />
            {loading && <span className="sub">searching…</span>}
            <button type="button" onClick={onClose} className="btn-ghost is-sm" title="Close (Esc)">
              Esc
            </button>
          </div>

          <div className="lc-xps-filters">
            <span className="label">Project:</span>
            <button type="button" className="lc-filter-chip" aria-pressed={agentFilter === null} onClick={() => setAgentFilter(null)}>
              All
            </button>
            {agents.map((a) => (
              <button key={a.id} type="button" className="lc-filter-chip" aria-pressed={agentFilter === a.id} onClick={() => setAgentFilter(a.id)}>
                {a.id}
              </button>
            ))}
          </div>

          <div className="lc-dialog-body lc-palette-list">
            {error && <div className="lc-palette-note is-error">{error}</div>}
            {!error && debouncedQuery.trim().length < 2 && (
              <div className="lc-palette-empty">Type at least 2 characters to search.</div>
            )}
            {!error && hits && hits.length === 0 && debouncedQuery.trim().length >= 2 && !loading && (
              <div className="lc-palette-empty">
                No results for "{debouncedQuery}" in the last 30 days
                {agentFilter ? ` (agent: ${agentFilter})` : ""}.
              </div>
            )}
            {!error && hits && hits.length > 0 && hits.map((hit, idx) => {
              const segments = parseSnippet(hit.snippet);
              return (
                <button
                  key={`${hit.agent_id}-${hit.uuid}-${hit.line_no}`}
                  type="button"
                  onClick={() => setPreviewHit(hit)}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  className={`lc-xps-hit${idx === selectedIdx ? " is-highlighted" : ""}`}
                >
                  <span className="meta">
                    <span className={`agent agent-color-${hit.agent_id}`}>{hit.agent_id}</span>
                    <span className="id">{hit.uuid.slice(0, 8)}…</span>
                    <span>{formatMtime(hit.mtime)}</span>
                    <span className="role">{hit.role}</span>
                  </span>
                  <span className="snippet">
                    {segments.map((seg, i) => (seg.highlight ? <mark key={i}>{seg.text}</mark> : <span key={i}>{seg.text}</span>))}
                  </span>
                </button>
              );
            })}
          </div>

          <footer className="lc-dialog-foot">
            <span><Kbd keys="↑↓" /> navigate</span>
            <span><Kbd keys="Enter" /> preview</span>
            <span><Kbd keys="Mod+Enter" /> resume</span>
            <span className="grow" />
            <span>{hits ? `${hits.length} ${hits.length === 1 ? "result" : "results"}` : ""}</span>
          </footer>
        </div>
      </div>
      {previewHit && (
        <ResumeViewer
          workingDir={previewHit.working_dir}
          uuid={previewHit.uuid}
          agentLabel={agentLabel(previewHit.agent_id)}
          onResume={(uuid) => {
            setPreviewHit(null);
            void openTab(previewHit.agent_id, agentLabel(previewHit.agent_id), { resume_uuid: uuid });
            onClose();
          }}
          onClose={() => setPreviewHit(null)}
        />
      )}
    </>
  );
}
