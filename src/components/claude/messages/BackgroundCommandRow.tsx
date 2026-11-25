// T1873 item 6 (owner s851 11:41, "what happened here?"): Claude Code delivers the completion of a
// background Bash - one the session or one of its workers started - through the same notification
// envelope as a subagent report. The launcher drew it as a red "Subagent failed ... The agent
// reported no result body". It is a command, not an agent: one neutral row with its exit code and
// a link to its output file, in both conversation styles.

import { openFilePreview } from "@/lib/file-preview-origin";
import { backgroundRowName } from "@/lib/background-commands";
import { SquareTerminal } from "lucide-react";
import type { BackgroundCommand } from "@/lib/task-notification";

export function BackgroundCommandRow({
  command,
  outputFile,
}: {
  command: BackgroundCommand;
  outputFile: string | null;
}) {
  // s852 (owner 17:28): "stopped" is neutral; only a command that ended on its own with a
  // non-zero exit is red "failed". A clean completion shows its exit code alone.
  const exit = command.exitCode !== null ? `exit ${command.exitCode}` : null;
  const failed = command.outcome === "failed";
  const status =
    command.outcome === "stopped" || failed
      ? [command.outcome, exit].filter(Boolean).join(" · ")
      : (exit ?? command.outcome);
  return (
    <div className="lc-nc-items">
      <div
        className="lc-nc-item"
        data-testid="background-command-row"
        data-outcome={command.outcome}
        data-nc-error={failed ? "true" : undefined}
        title={`A shell command that ran in the background ${command.outcome === "stopped" ? "was stopped (by the session, Claude Code or a signal) - not a failure" : `finished (${command.outcome})`}. It is not a subagent.`}
      >
        <div className={`lc-nc-act${failed ? " err" : ""}`} style={{ cursor: "default" }}>
          <SquareTerminal size={14} className="lc-nc-ic" aria-hidden />
          <span className="lc-nc-t">
            Background command <b>{backgroundRowName(command.description)}</b>
            <span className="lc-nc-r" data-testid="background-command-status">
              {status}
            </span>
          </span>
          <span className="lc-nc-sp" />
          {outputFile && (
            <button
              type="button"
              className="lc-nc-more"
              title={outputFile}
              onClick={(e) => openFilePreview(outputFile, e.currentTarget)}
            >
              output
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
