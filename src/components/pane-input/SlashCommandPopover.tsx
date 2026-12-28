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
      <div className={cls}>
        <div className="none">No commands match</div>
      </div>
    );
  }

  return (
    <div ref={containerRef} className={cls}>
      {commands.map((cmd, i) => {
        const isSelected = i === selectedIndex;
        // Session 185 ROUND 2 #11 enhance: render a category divider when the kind changes.
        // The items stay flat (the arrow-navigation index is preserved), the divider is visual only.
        const prevCmd = i > 0 ? commands[i - 1] : null;
        const showDivider = !prevCmd || prevCmd.kind !== cmd.kind;
        return (
          <div key={cmd.kind + ":" + cmd.name}>
            {showDivider && <div className="cat" aria-hidden>{categoryLabel(cmd.kind)}</div>}
            <div
              ref={(el) => { itemRefs.current[i] = el; }}
              onClick={() => onSelect(cmd)}
              onMouseEnter={() => onHoverIndex?.(i)}
              className="row"
              data-on={isSelected ? "1" : undefined}
            >
              <span className="name">
                /{cmd.name}
              </span>
              <span className="about">
                {cmd.description}
              </span>
            </div>
          </div>
        );
      })}
      <div className="keys">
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
