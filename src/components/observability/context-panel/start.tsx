// The start-up strip of the Context panel: what loaded before the first message, by group.
// B83: split out of `ContextPanel.tsx`.

import { ChevronDown, ChevronRight } from "lucide-react";
import type { ContextLedger, LedgerItem } from "@/lib/tauri";
import { openFilePreview } from "@/lib/file-preview-origin";
import { startSegments } from "@/lib/context-ledger";
import { GROUP_COLOR, k, Meas, Est, KindIcon, Label, type Opener } from "./format";
import { ItemRows } from "./turns";

export function StartStrip({ ledger, open, onToggle }: { ledger: ContextLedger; open: boolean; onToggle: () => void }) {
  const seg = startSegments(ledger);
  const s = ledger.startup;
  const groups = [...new Set(seg.map((x) => x.group))];
  return (
    <button type="button" className="lc-ctx-start" data-testid="context-start" aria-expanded={open} onClick={onToggle}>
      <span className="lc-ctx-sec">
        Session start <Meas n={s.total} /> before the first word {open ? <ChevronDown size={12} className="lc-ctx-chev" aria-hidden /> : <ChevronRight size={12} className="lc-ctx-chev" aria-hidden />}
      </span>
      <span className="lc-ctx-strip">
        {seg.map((x, i) => (
          <i
            key={i}
            className={x.residual ? "lc-ctx-hatch" : undefined}
            style={{ flex: x.tokens, background: x.residual ? undefined : GROUP_COLOR[x.group] }}
            title={`${x.group}: ${x.label} · ~${k(x.tokens)}`}
          />
        ))}
      </span>
      <span className="lc-ctx-legend">
        {groups.map((g) => {
          const t = seg.filter((x) => x.group === g).reduce((a, x) => a + x.tokens, 0);
          return (
            <span key={g}>
              <i className={g === "Tool schemas" ? "lc-ctx-hatch" : undefined} style={{ background: g === "Tool schemas" ? undefined : GROUP_COLOR[g] }} />
              {g}{" "}
              {g === "Tool schemas" ? (
                <span className="lc-ctx-est" title="measured total minus everything the transcript shows">
                  ~{k(s.residual_lo)}-{k(s.residual_hi)}
                </span>
              ) : (
                <Est n={t} />
              )}
            </span>
          );
        })}
      </span>
    </button>
  );
}

export function StartDetail({
  ledger,
  wide,
  threshold,
  openRecord,
  inline,
}: {
  ledger: ContextLedger;
  wide: boolean;
  threshold: number;
  openRecord: Opener;
  inline: Record<string, string>;
}) {
  const s = ledger.startup;
  const sys: LedgerItem = {
    kind: "reminder",
    label: "system prompt",
    chars: s.system_prompt_chars,
    est_tokens: s.system_prompt_tokens,
    basis: "chars",
    record_uuid: "",
  };
  const rows: LedgerItem[] = [
    ...s.parts.map(
      (p): LedgerItem => ({
        kind: p.label === "hook context" ? "hook" : p.group === "prompt" ? "user_prompt" : "reminder",
        label: p.label,
        chars: p.chars,
        est_tokens: p.est_tokens,
        basis: "chars",
        record_uuid: p.record_uuid,
      }),
    ),
    sys,
  ].sort((a, b) => b.est_tokens - a.est_tokens);
  const maxSchema = Math.max(1, ...s.tool_schemas.map((t) => t.chars));
  return (
    <div className="lc-ctx-startdet" data-testid="context-start-detail">
      <p className="lc-ctx-sec">
        Session start: measured <Meas n={s.total} /> tokens (request #0, all cache write)
      </p>
      <div className="lc-ctx-items">
        {s.files.map((f) => (
          <button
            key={f.path}
            type="button"
            data-testid="context-start-file"
            className="lc-ctx-it"
            title={`${f.path}${f.file_type ? ` (${f.file_type})` : ""} · ${f.chars.toLocaleString("en-US")} chars\nClick to open the file`}
            onClick={(e) => openFilePreview(f.path, e.currentTarget)}
          >
            <KindIcon kind="read" />
            <Label item={{ kind: "read", label: f.path }} />
            {wide && <span className="lc-ctx-bar" />}
            <span className="lc-ctx-tk">
              <Est n={f.est_tokens} />
            </span>
          </button>
        ))}
      </div>
      <ItemRows items={rows} keyPrefix="start" wide={wide} threshold={threshold} openRecord={openRecord} inline={inline} />
      <div className="lc-ctx-it" data-testid="context-start-residual">
        <KindIcon kind="tool_result" />
        <span className="lc-ctx-lb">tool schemas and framing (outside the transcript) = measured minus visible</span>
        {wide && <span className="lc-ctx-bar" />}
        <span className="lc-ctx-tk lc-ctx-est">
          ~{k(s.residual_lo)}-{k(s.residual_hi)}
        </span>
      </div>
      {s.tool_schemas.length > 0 && (
        <>
          <p className="lc-ctx-sec" style={{ marginTop: 10 }}>
            Tools loaded up front ({s.tool_schemas.length}; characters from the prompt snapshot)
          </p>
          <div className="lc-ctx-items">
            {s.tool_schemas.map((t) => (
              <div key={t.name} className="lc-ctx-it" data-testid="context-tool-schema">
                <KindIcon kind="tool_result" />
                <span className="lc-ctx-lb">{t.name}</span>
                {wide && (
                  <span className="lc-ctx-bar">
                    <i style={{ width: `${(100 * t.chars) / maxSchema}%` }} />
                  </span>
                )}
                <span className="lc-ctx-tk">
                  <span className="lc-ctx-dim">{k(t.chars)} ch</span> <Est n={t.est_tokens} title="estimated; outside the transcript" />
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------
