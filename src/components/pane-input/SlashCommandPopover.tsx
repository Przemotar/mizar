// T328 session 117 fix-batch-4: slash command suggestions popover.
// Rendered above PaneInput when the textarea startsWith "/". Filters as you type,
// arrow up/down navigate, Enter/Tab insert, Esc close.

import { useEffect, useRef } from "react";
import { Kbd } from "../ui/Kbd";
import { useOpenedByHand } from "@/lib/opened-by-hand";

export interface SlashCommandItem {
  name: string;
  description: string;
  // "file" = T1402 @path picker reusing this popover (categoryLabel → "Project files").
  kind: "builtin" | "user" | "skill" | "agent-cmd" | "agent-skill" | "plugin-cmd" | "plugin-skill" | "file";
  /** B270: the command this row is an alias of (`review` -> `code-review`), as Claude Code draws it. */
  aliasOf?: string;
  /** B270: a command the launcher has always known as a Claude Code TUI command (the old hand
   *  table); only these get the "no UI of its own" note when sent. */
  tui?: boolean;
}

interface Props {
  commands: SlashCommandItem[];
  selectedIndex: number;
  onSelect: (cmd: SlashCommandItem) => void;
  onHoverIndex?: (idx: number) => void;
}

export function SlashCommandPopover({ commands, selectedIndex, onSelect, onHoverIndex }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);
  // B183 (17): it pops in once, when his key opened it; filtering keeps the same element (both
  // returns below are one root <div>), so a keystroke never replays it.
  const cls = useOpenedByHand() ? "lc-slash-popover lc-pop-open" : "lc-slash-popover";

  // Auto-scroll selected item into view
  useEffect(() => {
    const el = itemRefs.current[selectedIndex];
    if (el) el.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  if (commands.length === 0) {
    return (
      <div className={cls} style={emptyStyle}>
        <div style={{ padding: "8px 12px", color: "var(--fg-muted)", fontSize: 12, fontStyle: "italic" }}>
          No commands match
        </div>
      </div>
    );
  }

  return (
    <div ref={containerRef} className={cls} style={popoverStyle}>
      {commands.map((cmd, i) => {
        const isSelected = i === selectedIndex;
        // Session 185 ROUND 2 #11 enhance: render a category divider when the kind changes.
        // The items stay flat (the arrow-navigation index is preserved), the divider is visual only.
        const prevCmd = i > 0 ? commands[i - 1] : null;
        const showDivider = !prevCmd || prevCmd.kind !== cmd.kind;
        return (
          <div key={cmd.kind + ":" + cmd.name}>
            {showDivider && (
              <div
                style={{
                  padding: "4px 12px 2px",
                  fontSize: 11,
                  fontFamily: "var(--font-mono)",
                  textTransform: "uppercase",
                  letterSpacing: "0.1em",
                  color: "var(--fg-muted)",
                  background: "var(--bg-base)",
                  borderTop: i > 0 ? "1px solid var(--border)" : "none",
                  marginTop: i > 0 ? 2 : 0,
                  fontWeight: 590,
                }}
                aria-hidden
              >
                {categoryLabel(cmd.kind)}
              </div>
            )}
            <div
              ref={(el) => { itemRefs.current[i] = el; }}
              onClick={() => onSelect(cmd)}
              onMouseEnter={() => onHoverIndex?.(i)}
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 8,
                padding: "6px 10px",
                cursor: "pointer",
                background: isSelected ? "var(--bg-elevated)" : "transparent",
                borderLeft: isSelected ? "2px solid var(--chip-on)" : "2px solid transparent",
                // Leave room below for the sticky hint bar so scrollIntoView("nearest")
                // doesn't park the selected item behind it (#20).
                scrollMarginBottom: 44,
              }}
            >
              <span style={{
                fontFamily: "var(--font-mono)",
                fontSize: 13,
                color: "var(--fg-primary)",
                fontWeight: 590,
                flexShrink: 0,
              }}>
                /{cmd.name}
              </span>
              <span style={{
                fontSize: 12,
                color: "var(--fg-secondary)",
                flex: 1,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}>
                {cmd.description}
              </span>
            </div>
          </div>
        );
      })}
      <div style={hintStyle}>
        {/* s804 — this line said "Enter send" while Enter now INSERTS the highlighted command.
            A keyboard hint that contradicts the keyboard is worse than no hint: it is the reason
            `/per` + Enter was typed in the first place. Seen only by screenshotting the running
            app — the unit tests never render this footer. */}
        <Kbd keys="↑↓" /> navigate · <Kbd keys="Tab" /> or <Kbd keys="Enter" /> insert ·{" "}
        <Kbd keys="Esc" /> close
      </div>
    </div>
  );
}

// Session 185 ROUND 2 #11 enhance: section headers per kind. Human-readable label.
function categoryLabel(kind: string): string {
  switch (kind) {
    case "builtin": return "Built-in";
    case "agent-cmd": return "Agent commands";
    case "agent-skill": return "Agent skills";
    case "user": return "User commands";
    case "skill": return "Global skills";
    case "plugin-cmd": return "Plugin commands";
    case "plugin-skill": return "Plugin skills";
    case "file": return "Project files"; // T1402 @path picker
    default: return "Other";
  }
}

// kindLabel removed in session 185 ROUND 2 #11 enhance — replaced by the category
// dividers in the popover (sorted per kind in PaneInput's filteredCommands).

const popoverStyle: React.CSSProperties = {
  position: "absolute",
  bottom: "100%",
  left: 8,
  right: 8,
  marginBottom: 4,
  background: "var(--bg-surface)",
  border: "1px solid var(--border)",
  borderRadius: 6,
  boxShadow: "var(--shadow-popover-up)",
  maxHeight: 280,
  overflow: "auto",
  zIndex: 50,
};

const emptyStyle: React.CSSProperties = {
  ...popoverStyle,
  maxHeight: 60,
};

const hintStyle: React.CSSProperties = {
  position: "sticky",
  bottom: 0,
  padding: "6px 10px",
  fontSize: 11,
  color: "var(--fg-muted)",
  background: "var(--bg-elevated)",
  borderTop: "1px solid var(--border)",
};

