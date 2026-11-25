// Hermes addendum Slice 5 (session 234): a read-only "why isn't the launcher
// working?" overlay. Shows claude binary resolution, launcher version, platform,
// config paths + existence, agent count. "Copy report" copies a plain-text
// dump for issue reporting (feeds the dogfood loop). Open via the command palette
// (the runtime-diagnostics entry). Mirrors the ShortcutsHelp modal pattern.

import { useEffect, useRef, useState } from "react";
import { useModalLayer } from "@/components/ui/Dialog";
import { Check, Copy, RefreshCw } from "lucide-react";
import { DialogHeader } from "@/components/ui/DialogHeader";
import { getRuntimeDiagnostics, type RuntimeDiagnostics as Diag } from "@/lib/tauri";
import { copyToClipboard } from "@/lib/copy-to-clipboard";

interface Props {
  open: boolean;
  onClose: () => void;
}

function diagnosticsToText(d: Diag): string {
  const lines = [
    "# Mizar — runtime diagnostics",
    `launcher_version: ${d.launcher_version}`,
    `platform: ${d.platform}`,
    `claude_binary_found: ${d.claude_binary_found}`,
    `claude_binary: ${d.claude_binary}`,
    `cwd: ${d.cwd ?? "(unknown)"}`,
    `agent_count: ${d.agent_count}`,
    "agent_config_paths:",
    ...d.agent_config_paths.map((p) => `  [${p.exists ? "x" : " "}] ${p.path}`),
  ];
  return lines.join("\n");
}

function Row({ label, value, ok }: { label: string; value: string; ok?: boolean }) {
  const tone = ok === undefined ? "" : ok ? " is-ok" : " is-bad";
  return (
    <li className="lc-diag-row">
      <span className="k">{label}</span>
      <span className={`v${tone}`}>{value}</span>
    </li>
  );
}

export function RuntimeDiagnostics({ open, onClose }: Props) {
  const [diag, setDiag] = useState<Diag | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const refresh = () => {
    setError(null);
    getRuntimeDiagnostics()
      .then(setDiag)
      .catch((e) => setError(String(e)));
  };

  useEffect(() => {
    if (!open) return;
    refresh();
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    // R03: capture phase, so this overlay's Esc is handled before a pane's interrupt listener.
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [open, onClose]);

  // R12: modal layer - focus moves in, Tab stays in, focus returns on close; counted by anyDialogOpen.
  const layerRef = useRef<HTMLDivElement | null>(null);
  useModalLayer(layerRef, open);
  if (!open) return null;

  const handleCopy = async () => {
    if (!diag) return;
    if (await copyToClipboard(diagnosticsToText(diag))) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  // B171: the dialog shell's look (scrim, .lc-dialog, the 44 px head, the actions row); the layer,
  // focus and capture-phase Esc stay this overlay's own (R03, R12).
  return (
    <div
      className="lc-enter-fade lc-scrim"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={layerRef} role="dialog" aria-modal="true" aria-label="Runtime diagnostics" tabIndex={-1}
        className="lc-enter-rise lc-dialog lc-diag-dialog"
      >
        <DialogHeader
          title="Runtime diagnostics"
          onClose={onClose}
          actions={
            <button type="button" onClick={refresh} className="lc-icon-btn" title="Refresh" aria-label="Refresh">
              <RefreshCw size={13} />
            </button>
          }
        />

        <div className="lc-dialog-body lc-diag-body">
          {error ? (
            <p className="lc-dialog-error">Failed to fetch diagnostics: {error}</p>
          ) : !diag ? (
            <p className="lc-dialog-hint">Loading…</p>
          ) : (
            <ul className="lc-diag-rows">
              <Row label="launcher" value={diag.launcher_version} />
              <Row label="platform" value={diag.platform} />
              <Row label="claude binary" value={diag.claude_binary_found ? "found ✓" : "NOT found ✗"} ok={diag.claude_binary_found} />
              <Row label="claude path" value={diag.claude_binary} ok={diag.claude_binary_found} />
              <Row label="cwd" value={diag.cwd ?? "(unknown)"} />
              <Row label="agents" value={String(diag.agent_count)} ok={diag.agent_count > 0} />
              <li className="lc-diag-row is-block">
                <span className="k">agents-config.yaml:</span>
                <ul className="lc-diag-paths">
                  {diag.agent_config_paths.map((p) => (
                    <li key={p.path} className={p.exists ? "is-on" : undefined}>
                      <span className="mark">{p.exists ? <Check size={11} aria-label="exists" /> : "·"}</span>{" "}
                      <span>{p.path}</span>
                    </li>
                  ))}
                </ul>
              </li>
            </ul>
          )}
        </div>

        <div className="lc-dialog-actions">
          <span className="lc-dialog-hint">Esc closes</span>
          <button
            type="button"
            onClick={handleCopy}
            disabled={!diag}
            className="btn-ghost"
            title="Copy diagnostic report (for reporting)"
          >
            {copied ? <><Check size={12} aria-hidden /> Copied</> : <><Copy size={12} aria-hidden /> Copy report</>}
          </button>
        </div>
      </div>
    </div>
  );
}
