import { useEffect, useState } from "react";
import { PaneShell } from "@/components/pane/PaneShell";
import { useTabsStore } from "@/stores/tabsStore";
import { useAgentsStore } from "@/stores/agentsStore";
import { listActiveSessions } from "@/lib/tauri";
import { fetchClaudeCliOptions, type ClaudeCliOptions } from "@/lib/claude-cli-help";
import { readAgentExtras, type AgentExtended } from "@/lib/agent-extras";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

interface Props {
  sessionId: string;
}

// Detached window renderer. s691 (user ruling "the full UI right away"): renders the FULL pane UI
// (PaneShell → StreamView custom rendering, per-pane AUQ/permission prompts, queue, statusline)
// instead of the old raw-xterm mirror — a detached window now looks 1:1 like a docked pane.
// Mechanism: the live session (shared Rust SessionRegistry) is ADOPTED into this webview's own
// tabsStore (each window has its own store instance) — the exact machinery dock-to-grid uses in
// the main window, pointed the other way. StreamView replays the transcript JSONL for settled
// content, so the adopted pane shows history despite this window subscribing late.
export function DetachedView({ sessionId }: Props) {
  const adoptSession = useTabsStore((s) => s.adoptSession);
  const tab = useTabsStore((s) => s.tabs.find((t) => t.session?.session_id === sessionId));
  const refreshAgents = useAgentsStore((s) => s.refresh);
  const [agentsExt, setAgentsExt] = useState<AgentExtended[]>([]);
  const [cliOptions, setCliOptions] = useState<ClaudeCliOptions | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Mirror MainShell's boot loads — this webview is a separate React root, so the
  // agent/CLI context the pane chrome reads must be fetched here too.
  useEffect(() => {
    void refreshAgents();
    void readAgentExtras().then(setAgentsExt).catch(() => setAgentsExt([]));
    void fetchClaudeCliOptions().then(setCliOptions).catch(() => setCliOptions(null));
  }, [refreshAgents]);

  useEffect(() => {
    let cancelled = false;
    listActiveSessions()
      .then((list) => {
        if (cancelled) return;
        const info = list.find((x) => x.session_id === sessionId);
        if (!info) {
          setError(`Session ${sessionId.slice(0, 8)} is not in the live registry (already closed?).`);
          return;
        }
        adoptSession(
          {
            session_id: info.session_id,
            agent_id: info.agent_id,
            working_dir: info.working_dir,
            spawned_at: info.spawned_at,
            // B492: the popped-out pane counts background work from the same process start
            process_started_at: info.process_started_at ?? null,
            // B433: the header's "remote" mark in the detached window too
            remote_control: info.remote_control === true,
          },
          info.agent_id,
        );
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, adoptSession]);

  const agent = agentsExt.find((a) => a.id === tab?.agentId);

  return (
    <div className="lc-window">
      {/* s832 (user, live): the button used to be position:absolute over the pane header's right
          corner, covering the ⋯ overflow menu (the only door to the debug terminal) and ✕. It is
          IN FLOW now — its own strip above the pane — so no header control can end up under it.
          B171 3b: the strip is the windows' shared chrome row, the button the shell's small ghost. */}
      <div className="lc-window-bar is-end">
        <button
          type="button"
          className="btn-ghost is-sm"
          onClick={() => {
            void (async () => {
              try {
                const sessions = await listActiveSessions();
                const info = sessions.find((x) => x.session_id === sessionId);
                if (!info) return;
                await emit("lc-dock-session", info);
                await getCurrentWindow().close();
              } catch (e) {
                console.error("dock-to-grid failed:", e);
              }
            })();
          }}
          title="Adopt this session as a pane in the main window's grid"
        >
          Dock to grid
        </button>
      </div>
      {error ? (
        <div className="lc-window-note is-error">{error}</div>
      ) : !tab ? (
        <div className="lc-window-note">Attaching to session {sessionId.slice(0, 8)}…</div>
      ) : (
        <div className="flex-1 min-h-0">
          <PaneShell tab={tab} agent={agent} cliOptions={cliOptions} isActive />
        </div>
      )}
    </div>
  );
}
