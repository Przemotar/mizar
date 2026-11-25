// T328 session 122 fix Bug O — Radix DropdownMenu wrapper z portal + auto-flip placement.
// Replaces the native <details> in PaneHeader (3x ModeDropdown) + AppBar (ViewModeToggle).
// The native <details> had: no portal (clipped by a parent overflow:hidden) and no auto-flip
// (always opened below the summary, off-viewport when the AppBar sits at the bottom). Radix gives a portal,
// auto-placement (collision-aware), click-outside-close, keyboard nav, ARIA — out of box.
//
// Inline styles match the existing chip visual (the rest of the codebase uses inline too) — zero Tailwind
// disruption, keeping the current look-and-feel.

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { Z } from "@/lib/z-layers";

export interface HeaderDropdownProps {
  /** Leading label shown before the value ("perm", "eff", "view", "View"). */
  label: string;
  /** Accessibility tooltip text. */
  title: string;
  /** Currently selected raw value (must be one of options). */
  value: string;
  /** Optional human-readable label for `value`; default = `value` as-is. */
  valueLabel?: string;
  /** Available options (raw strings). */
  options: string[];
  /** Selection callback. */
  onChange: (v: string) => void;
  /** Per-item render override. Default: ✓ + plain option string. */
  renderItem?: (option: string, isSelected: boolean) => ReactNode;
  /** Optional footer note rendered under the list (e.g. "Takes effect after 'Restart'"). */
  footer?: ReactNode;
  /** Min content width (px). Default 160. */
  minWidth?: number;
  /** Trigger visual preset. 'mode' = PaneHeader chip (mono, smaller); 'view' = AppBar (sans). */
  variant?: "mode" | "view";
  /** Content alignment relative to trigger. Default 'start'. */
  align?: "start" | "center" | "end";
  /** B155 (A4): the value alone, without "label:" (the statusline's "high · ask"). The label stays
   *  the trigger's accessible name. */
  hideLabel?: boolean;
  /** B367: a long list (every project) scrolls inside the room the window leaves it. */
  scroll?: boolean;
  /** B367: the menu's layer; one opened from inside a dialog passes `Z.dialogPopover`. */
  zIndex?: number;
}

export function HeaderDropdown({
  label,
  title,
  value,
  valueLabel,
  options,
  onChange,
  renderItem,
  footer,
  minWidth = 160,
  variant = "mode",
  align = "start",
  hideLabel = false,
  scroll = false,
  zIndex = Z.popover,
}: HeaderDropdownProps) {
  const triggerStyle: React.CSSProperties =
    variant === "mode"
      ? {
          listStyle: "none",
          cursor: "pointer",
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          background: "var(--bg-surface)",
          border: "1px solid var(--border)",
          borderRadius: 4,
          padding: "3px 6px 3px 9px",
          fontSize: 11,
          color: "var(--fg-primary)",
          fontFamily: "var(--font-mono)",
          userSelect: "none",
        }
      : {
          listStyle: "none",
          cursor: "pointer",
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          background: "transparent",
          border: "1px solid var(--border-subtle)",
          borderRadius: 4,
          padding: "2px 8px",
          fontSize: 12,
          color: "var(--fg-secondary)",
          fontFamily: "var(--font-body)",
          userSelect: "none",
        };

  const contentStyle: React.CSSProperties = {
    minWidth,
    // Audit 2026-11-20: a long footer note (the effort pick's scope) set the menu's width on one
    // line - it ran from the window's left edge past its right one, the note cut mid-word. The note
    // wraps under a list-sized menu instead, never wider than the space beside the trigger.
    maxWidth: "min(340px, var(--radix-dropdown-menu-content-available-width, 340px))",
    background: "var(--bg-elevated)",
    border: "1px solid var(--border-subtle)",
    borderRadius: 6,
    boxShadow: "var(--shadow-dropdown)",
    padding: 4,
    zIndex,
    ...(scroll ? { maxHeight: "min(420px, var(--radix-dropdown-menu-content-available-height))", overflowY: "auto" } : {}),
  };

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          title={title}
          style={triggerStyle}
          className="lc-mode-trigger"
          aria-label={hideLabel ? `${label}: ${typeof valueLabel === "string" ? valueLabel : value}` : undefined}
        >
          {!hideLabel && <span className="lc-hdd-label" style={{ opacity: 0.6, marginRight: 2 }}>{label}:</span>}
          <span style={{ fontWeight: variant === "mode" ? 500 : 600, color: "var(--fg-primary)" }}>
            {valueLabel ?? value}
          </span>
          <ChevronDown size={12} aria-hidden style={{ display: "inline-block", opacity: 0.6, marginLeft: 2, verticalAlign: "-2px" }} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          sideOffset={4}
          align={align}
          avoidCollisions
          collisionPadding={8}
          style={contentStyle}
        >
          {options.map((o) => {
            const selected = o === value;
            return (
              <DropdownMenu.Item
                key={o}
                onSelect={() => onChange(o)}
                style={{
                  outline: "none",
                  display: "flex",
                  alignItems: variant === "mode" ? "center" : "flex-start",
                  flexDirection: variant === "mode" ? "row" : "column",
                  gap: variant === "mode" ? 6 : 2,
                  width: "100%",
                  background: selected
                    ? "var(--bg-hover)"
                    : "transparent",
                  border: "none",
                  borderRadius: 4,
                  padding: variant === "mode" ? "5px 10px" : "6px 10px",
                  cursor: "pointer",
                  textAlign: "left",
                  fontFamily: variant === "mode" ? "var(--font-mono)" : undefined,
                  fontSize: variant === "mode" ? 11 : 13,
                  color: "var(--fg-primary)",
                }}
              >
                {renderItem ? (
                  renderItem(o, selected)
                ) : (
                  <>
                    {selected && (
                      <Check size={12} aria-hidden style={{ color: "var(--fg-primary)" }} />
                    )}
                    <span style={{ flex: 1 }}>{o}</span>
                  </>
                )}
              </DropdownMenu.Item>
            );
          })}
          {footer && (
            <div
              style={{
                borderTop: "1px solid var(--border-subtle)",
                marginTop: 4,
                padding: "4px 10px 0",
                fontSize: 11,
                color: "var(--fg-muted)",
                fontStyle: "italic",
              }}
            >
              {footer}
            </div>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
