import { Maximize2, Puzzle } from "lucide-react";
import type { RawContentBlock } from "@/lib/claude-session";
// T569 #2 session 226: compact Skill widget. The injected SKILL.md body used to render as
// a full inline UserTextMessage (taking the whole window). Now: a chip "🧩 Skill: <name>"
// (click → side-panel preview) + a ⛶ button (→ popup). Body travels via block.skillBody.

interface Props {
  input: Record<string, unknown>;
  result?: { content: string | unknown[]; isError: boolean };
  skillBody?: string;
}

function resultToString(result?: { content: string | unknown[] }): string {
  if (!result) return "";
  if (typeof result.content === "string") return result.content;
  if (Array.isArray(result.content)) {
    return (result.content as (RawContentBlock | null)[]).map((c) => (typeof c?.text === "string" ? c.text : "")).join("");
  }
  return "";
}

function skillNameFrom(input: Record<string, unknown>, result?: { content: string | unknown[] }): string {
  if (typeof input.skill === "string" && input.skill.trim()) return input.skill.trim();
  const m = resultToString(result).match(/Launching skill:\s*(.+)/i);
  return m ? m[1].trim() : "skill";
}

export function SkillToolUI({ input, result, skillBody }: Props) {
  const name = skillNameFrom(input, result);
  const hasBody = typeof skillBody === "string" && skillBody.trim().length > 0;

  const openPanel = () =>
    window.dispatchEvent(new CustomEvent("lc-open-skill-preview", { detail: { name, body: skillBody ?? "" } }));
  const openPopup = () =>
    window.dispatchEvent(new CustomEvent("lc-open-skill-popup", { detail: { name, body: skillBody ?? "" } }));

  const accent = "var(--skill-accent)"; // skill purple (src/theme/tokens.css)

  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 4, margin: "3px 0", maxWidth: "100%" }}>
      <button
        type="button"
        onClick={hasBody ? openPanel : undefined}
        disabled={!hasBody}
        title={hasBody ? `Preview skill "${name}" in side panel` : "Skill is loading…"}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          padding: "2px 10px",
          height: 22,
          borderRadius: 11,
          border: `1px solid color-mix(in oklch, ${accent} 40%, transparent)`,
          background: `color-mix(in oklch, ${accent} 10%, transparent)`,
          color: accent,
          cursor: hasBody ? "pointer" : "default",
          fontSize: 12,
          fontWeight: 590,
          fontFamily: "var(--font-body)",
          maxWidth: "100%",
          minWidth: 0,
        }}
      >
        <Puzzle size={13} aria-hidden style={{ flexShrink: 0, verticalAlign: "-2px" }} />
        <span style={{ opacity: 0.8, fontWeight: 500 }}>Skill:</span>
        <span
          style={{
            fontFamily: "var(--font-mono)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            minWidth: 0,
          }}
        >
          {name}
        </span>
      </button>
      {hasBody && (
        <button
          type="button"
          onClick={openPopup}
          title="Open skill preview in popup"
          aria-label="Open in popup"
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 22,
            height: 22,
            borderRadius: 6,
            border: "1px solid var(--border)",
            background: "transparent",
            color: "var(--fg-muted)",
            cursor: "pointer",
            fontSize: 12,
            lineHeight: 1,
          }}
        >
          <Maximize2 size={12} aria-hidden />
        </button>
      )}
    </div>
  );
}
