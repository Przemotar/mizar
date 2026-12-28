import { AppWindow, Bot, CircleX } from "lucide-react";
import { openSubagentWindow } from "@/lib/subagent-window";
import { useSubagentViewStore } from "@/stores/subagentViewStore";
import type { Helper } from "./use-helpers";

/** What a helper that is not working says in place of what it does. */
const ENDED: Partial<Record<Helper["dot"], string>> = { failed: "failed", stopped: "stopped", stale: "silent for a while" };

/** A helper: its name, what it does, for how long; a click opens its own conversation in the pane. */
export function HelperRow({ helper: h, sessionId }: { helper: Helper; sessionId: string }) {
  const Icon = h.dot === "failed" ? CircleX : Bot;
  return (
    <li className="helper" data-testid="dock-helper" data-dot={h.dot} data-running={h.running ? "1" : undefined}>
      <button type="button" className="row" disabled={!h.canOpen} title={h.hint} onClick={() => useSubagentViewStore.getState().enter(sessionId, { parentSessionId: sessionId, agentId: h.id, title: h.name, workingDir: h.workingDir })}>
        <Icon size={14} aria-hidden />
        <span className="name">{h.name}</span>
        <span className="doing">{ENDED[h.dot] ?? h.doing}</span>
        <span className="time">{h.time}</span>
      </button>
      {h.canOpen && (
        <button type="button" className="ui-ib" aria-label="Open in its own window" title="Open in its own window" onClick={() => void openSubagentWindow(sessionId, h.id, h.name, h.state).catch(() => {})}>
          <AppWindow size={13} aria-hidden />
        </button>
      )}
    </li>
  );
}
