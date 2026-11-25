// T1843 visual audit H1 + M3 (s850): ONE icon set. Every tool row, chip and chrome control draws a
// lucide line icon - the set the New conversation style already uses - instead of an emoji or a
// text glyph. Emoji render in the OS colour font (a yellow folder next to a line icon), text
// glyphs follow the text colour and weight of whatever font happens to carry them.
//
// The tool -> icon mapping lives HERE once, so the Classic rows, the New rows and the Context
// panel cannot drift apart again.

import { createElement } from "react";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  FilePlus,
  FileText,
  GitBranch,
  Globe,
  Image as ImageIcon,
  ListChecks,
  MessageSquare,
  Pencil,
  Puzzle,
  Search,
  Terminal,
  Wrench,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";
import { actionKind, type ActionKind } from "@/lib/conversation-new";

export const ACTION_ICON: Record<ActionKind, LucideIcon> = {
  read: FileText,
  image: ImageIcon,
  create: FilePlus,
  edit: Pencil,
  command: Terminal,
  search: Search,
  web: Globe,
  agent: Bot,
  skill: Puzzle,
  todo: ListChecks,
  question: MessageSquare,
  other: Wrench,
};

/** The icon for a tool call. Plan-mode and worktree tools have their own; the rest follow the
 *  action kind the New style groups by. */
export function toolIconComponent(toolName: string, input?: Record<string, unknown>): LucideIcon {
  switch (toolName) {
    case "EnterPlanMode":
    case "ExitPlanMode":
    case "Updated plan":
      return ClipboardList;
    case "EnterWorktree":
    case "ExitWorktree":
      return GitBranch;
  }
  return ACTION_ICON[actionKind({ toolName, input: input ?? {} } as Parameters<typeof actionKind>[0])];
}

// s850 after-fix verification: Tailwind's preflight makes every <svg> `display: block`, so a caret
// inside a button that is not a flex container broke onto its own line ABOVE its label ("Show",
// "List N done", "Details"). The caret is inline on its own; the disclosure buttons are inline-flex too.
const CARET_STYLE = { display: "inline-block", flexShrink: 0, verticalAlign: "-2px" } as const;

/** A fold's caret (was the text glyphs ▸ / ▾): right = closed, down = open. */
export function FoldCaret({ open, size = 12 }: { open: boolean; size?: number }) {
  return open ? (
    <ChevronDown size={size} aria-hidden style={CARET_STYLE} />
  ) : (
    <ChevronRight size={size} aria-hidden style={CARET_STYLE} />
  );
}

/** An in-place expander's caret (was ▼ / ▲): down = show more, up = collapse. */
export function ExpandCaret({ expanded, size = 12 }: { expanded: boolean; size?: number }) {
  return expanded ? (
    <ChevronUp size={size} aria-hidden style={CARET_STYLE} />
  ) : (
    <ChevronDown size={size} aria-hidden style={CARET_STYLE} />
  );
}

/** A tool's icon at the row size (14 px, stroke follows the text colour). */
export function ToolIcon({
  toolName,
  input,
  size = 14,
  style,
  ...rest
}: { toolName: string; input?: Record<string, unknown>; size?: number } & Omit<LucideProps, "ref">) {
  const Icon = toolIconComponent(toolName, input);
  // T1849 item 8 (s850): a caller's `style` used to REPLACE this one, so the Classic `Edit(...)`
  // header's icon lost its inline display and took a line of its own (same class as CARET_STYLE).
  // createElement, not JSX: the icon is a lucide component picked per tool (never created here), and
  // the compiler lint reads `<Icon/>` of a render-time value as a component defined during render.
  return createElement(Icon, { size, "aria-hidden": true, ...rest, style: { ...CARET_STYLE, ...style } });
}
