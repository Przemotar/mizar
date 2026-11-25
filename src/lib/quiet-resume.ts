// T1773 (owner s847 08:34 + 08:59) — "resume must LOAD the session, not send it a message".
//
// WHO SENDS IT — settled by measurement, not by argument:
//
//   · the launcher does not. Its resume path passes `--resume <uuid>` and nothing else
//     (`sessions.rs` / `model.rs`), and `~/.claude-launcher/pty-auto-writes.jsonl` — every
//     launcher-originated PTY write, all time — holds no resume-time entry (auq-answer x15,
//     subagent-view-open x1, composer-clear-after-interrupt x1). The only writes the Rust side
//     makes at spawn are terminal capability replies (`\x1b[1;1R`, `\x1b[?1;2c`, first 3 s) and
//     the workspace-trust dialog driver — neither is a message and neither presses Enter.
//   · CLAUDE CODE does. Both lines the owner photographed are string literals in the `claude`
//     binary on this machine (2.1.278, s847): "Continue from where you left off. Note: this
//     session was automatically restarted after its process exited unexpectedly; the user has not
//     sent a new message since the restart…" and "No response requested." — next to the
//     `interrupted_turn` telemetry event. The auto-continue banner is CC's too:
//     `"Usage limit reached · continuing automatically " + … + " · esc or type to cancel"`.
//
// SO THE FIX IS NOT "STOP WRITING" — nothing writes. It is to give the operator Claude Code's own
// way out: Esc. One click when he wants it, and automatically when he has said "resume this agent
// quietly". Changing what CC does on `--resume` is not ours (task non-goal).

import type { CcUsageLimit } from "@/lib/cc-usage-limit";

/** Claude Code's own cancel key for the auto-continue wait, from its own banner text. */
export const AUTO_CONTINUE_CANCEL = "\x1b";

/** Per-agent switch, one key per agent so two panes cannot share an answer. */
export function quietResumeKey(agentId: string): string {
  return `cl-quiet-resume-v1:${agentId}`;
}

/** Is "resume quietly" on for this agent? Default OFF: the launcher sends nothing unasked. */
export function quietResumeEnabled(agentId: string, storage?: Storage | null): boolean {
  try {
    return (storage ?? window.localStorage)?.getItem(quietResumeKey(agentId)) === "true";
  } catch {
    return false;
  }
}

export function setQuietResume(agentId: string, on: boolean, storage?: Storage | null): void {
  try {
    (storage ?? window.localStorage)?.setItem(quietResumeKey(agentId), on ? "true" : "false");
  } catch {
    /* a storage-less window keeps the default (off) rather than failing a resume */
  }
}

/**
 * Is Claude Code telling the operator it will continue on its own? `false` for every other limit
 * phase: `grace` is CC still answering, `reset-pending` needs HIS Enter, `reached` promises
 * nothing. Only the phase whose own banner offers Esc may be answered with Esc.
 */
export function isAutoContinuing(limit: CcUsageLimit | null | undefined): boolean {
  return limit?.phase === "auto-continue";
}

/**
 * Should the launcher press Esc for him right now?
 *
 * Three conditions, all of them his: the agent is set to resume quietly, Claude Code is in the
 * state whose banner offers Esc, and the launcher has not already sent it for this state. The
 * last one is what keeps a 10 Hz screen poll from typing Esc ten times a second.
 */
export function shouldCancelAutoContinue(args: {
  limit: CcUsageLimit | null | undefined;
  quietResume: boolean;
  alreadySent: boolean;
}): boolean {
  return args.quietResume && !args.alreadySent && isAutoContinuing(args.limit);
}
