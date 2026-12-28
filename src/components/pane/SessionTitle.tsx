// The session's title in its pane header; a double click renames it (Enter keeps, Esc drops, leaving the field keeps).
import { useEffect, useRef, useState } from "react";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const MAX = 60;

export function SessionTitle({ tab, agentNames }: { tab: Tab; agentNames: string[] }) {
  const title = tab.sessionTitle ?? tab.label;
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const editing = draft !== null;
  // the field leaving the page also fires its blur, which must not keep what Esc dropped
  const left = useRef(false);
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  if (editing) {
    const leave = () => {
      left.current = true;
      setDraft(null);
    };
    const keep = () => {
      if (left.current) return;
      const next = draft.trim().slice(0, MAX);
      if (next && next !== title) useTabsStore.getState().renameTab?.(tab.tabId, next);
      leave();
    };
    return (
      <input
        ref={input}
        autoFocus
        className="session-title session-title--editing"
        value={draft}
        maxLength={MAX}
        aria-label="Session title"
        title={`Enter = save, Esc = cancel. Max ${MAX} characters.`}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={keep}
        onKeyDown={(e) => {
          if (e.key === "Enter") keep();
          else if (e.key === "Escape") leave();
          if (e.key === "Enter" || e.key === "Escape") e.preventDefault();
          e.stopPropagation(); // the pane's own keys stay out of the field
        }}
      />
    );
  }
  // a title that is only the project's name says nothing: the session has none yet
  const untitled = agentNames.includes(title.trim());
  return (
    <span
      className={untitled ? "session-title is-untitled" : "session-title"}
      title="Double-click to rename"
      onDoubleClick={(e) => {
        e.stopPropagation();
        left.current = false;
        setDraft(title);
      }}
    >
      {untitled ? "new session" : title}
    </span>
  );
}
