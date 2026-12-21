// B634: a project's worktree setup, under its row in Project settings - the command run in each new
// worktree before the session starts, and whether the worktree goes when its session ends. Kept on
// this machine (lib/worktree-setup.ts), never in the repository.

import { NO_SETUP, useWorktreeSetupStore } from "@/lib/worktree-setup";
import { isMacPlatform } from "@/lib/platform-keys";
import "./worktree-setup.css";

export function WorktreeSetupPanel({ projectId }: { projectId: string }) {
  const saved = useWorktreeSetupStore((s) => s.byProject[projectId] ?? NO_SETUP);
  const set = useWorktreeSetupStore((s) => s.set);
  const shell = isMacPlatform() ? "your login shell" : "Git Bash";
  return (
    <div className="lc-wts" data-testid="worktree-setup-panel">
      <label className="lc-dialog-label">
        Command run in each new worktree
        <textarea
          className="lc-field is-mono"
          data-testid="worktree-setup-command"
          rows={2}
          spellCheck={false}
          value={saved.command}
          placeholder="pnpm install && cp ../../../.env .env"
          onChange={(e) => set(projectId, { command: e.target.value })}
        />
      </label>
      <p className="lc-wts-hint">
        Runs in each new worktree of this project before its session starts ({shell}, in the worktree&apos;s folder);
        the pane shows its output and waits for it to finish. Kept on this machine, never in the repository.
      </p>
      <label className="lc-wts-check">
        <input
          type="checkbox"
          data-testid="worktree-setup-cleanup"
          checked={saved.cleanup}
          onChange={() => set(projectId, { cleanup: !saved.cleanup })}
        />
        <span>Remove the worktree when its session ends - only when nothing in it is uncommitted; files Git ignores (.env, node_modules) go with it, its branch only when merged</span>
      </label>
    </div>
  );
}
