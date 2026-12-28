// The row a card's keys are on. In a question with previews Claude Code draws only its own cursor's preview, so the card and
// the terminal keep ONE cursor: the card's moves Claude Code's, and one moved in the terminal moves the card's.
import { useEffect, useRef, useState } from "react";
import type { AuqMenu } from "@/lib/pty-auq";

export function useCardCursor(menu: AuqMenu, onMove?: (pos: number) => void) {
  const last = Math.max(0, menu.options.length - 1);
  const caret = Math.max(0, menu.options.findIndex((o) => o.selected));
  const [at, setAt] = useState(caret);
  const focus = Math.min(at, last);

  // every preview seen is kept: Claude Code shows one at a time
  const seen = useRef(new Map<string, string>());
  const key = (label: string) => JSON.stringify([menu.header, label]);
  for (const o of menu.options) if (o.preview) seen.current.set(key(o.label), o.preview);
  const previews = menu.options.some((o) => o.preview);
  const browse = previews && Boolean(onMove);
  const row = menu.options[focus];

  // the rows the card asked Claude Code to move to, oldest first: its cursor landing on one is the card's own doing;
  // anywhere else it was moved in the terminal, and the card follows
  const asked = useRef<number[]>([]);
  useEffect(() => {
    const i = asked.current.indexOf(caret);
    if (i >= 0) {
      if (i === asked.current.length - 1) asked.current = [];
      return;
    }
    asked.current = [];
    setAt(caret);
  }, [caret, menu.header]);
  // the next request starts on Claude Code's own row, not on the one the arrows left
  const request = menu.screenKey ?? menu.header;
  const [asks, setAsks] = useState(request);
  if (asks !== request) {
    setAsks(request);
    setAt(caret);
  }

  const move = (pos: number) => {
    setAt(pos);
    if (!browse || pos === focus) return;
    if (pos === caret && asked.current.length === 0) return;
    asked.current.push(pos);
    onMove?.(pos);
  };
  return { focus, setAt, move, previews, browse, preview: row?.preview ?? (row ? seen.current.get(key(row.label)) : undefined), step: (delta: number) => move(Math.min(last, Math.max(0, focus + delta))) };
}
