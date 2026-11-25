// B618 (measurement only): a mod that observes a Claude Code session and changes nothing. Loaded
// with `claude --plugin-dir <this folder>` (or CLAUDE_CODE_PLUGIN_DIRS), never installed into
// ~/.claude. Every hook passes `next(e)` through untouched and appends one line to
// <MIZAR_MOD_PROBE_DIR or <plugin>/out>/<session id>.jsonl: the wall clock (ms since the epoch,
// the same clock the screen harness stamps with), the event, its few fields and the hook's own
// cost (`selfMs`, the time spent in this module around the engine's work).
//
// The engine's file API writes whole files only, so the log is kept in memory and rewritten; a
// probe session is a handful of turns, so this stays small.

let dir = null;
let file = null;
let lines = [];
let writing = Promise.resolve();

async function where($) {
  if (file) return file;
  dir = dir ?? (await $.env.get("MIZAR_MOD_PROBE_DIR")) ?? `${$.plugin.root}/out`;
  const id = await $.session.id().catch(() => "unknown");
  file = `${dir}/${id}.jsonl`;
  return file;
}

async function log($, ev, fields, t0) {
  const t = Date.now();
  lines.push(JSON.stringify({ t, ev, ...fields, selfMs: t0 === undefined ? undefined : t - t0 }));
  const path = await where($);
  const text = lines.join("\n") + "\n";
  writing = writing.then(() => $.fs.write(path, text)).catch(() => {});
  return writing;
}

export const register = (on) => {
  on("session.start", async ($, e, next) => {
    const t0 = Date.now();
    file = null;
    lines = [];
    await log($, "session.start", { source: e.source }, t0);
    return next(e);
  });

  on("prompt.submit", async ($, e, next) => {
    const t0 = Date.now();
    await log($, "prompt.submit", { chars: String(e.text ?? "").length, command: e.command?.name }, t0);
    return next(e);
  });

  on("command.run", async ($, e, next) => {
    const t0 = Date.now();
    await log($, "command.run", { command: e.command }, t0);
    return next(e);
  });

  on("turn.start", async ($, e, next) => {
    const t0 = Date.now();
    await log($, "turn.start", { agentId: e.agentId, turnId: e.turnId }, t0);
    return next(e);
  });

  on("tool.call", async ($, e, next) => {
    const t0 = Date.now();
    await log($, "tool.call", { tool: e.tool }, t0);
    const ran = await next(e);
    await log($, "tool.done", { tool: e.tool, isError: ran?.isError === true, denied: ran?.deny !== undefined });
    return ran;
  });

  // The verdict beneath (rules, mode, PreToolUse): an `ask` is the moment a permission prompt is
  // about to be put to the person, which the screen shows only once drawn.
  on("tool.check", async ($, e, next) => {
    const verdict = await next(e);
    const t0 = Date.now();
    await log($, "tool.check", { tool: e.tool, decision: verdict?.decision, agentId: e.agentId }, t0);
    return verdict;
  });

  // Auto mode settles an `ask` with its classifier here, and no prompt is shown.
  on("tool.judge", async ($, e, next) => {
    const verdict = await next(e);
    await log($, "tool.judge", { tool: e.tool, decision: verdict?.decision });
    return verdict;
  });

  // The classic events: PermissionRequest is the prompt actually put to the person; Notification
  // is Claude Code's own "needs your attention"; StopFailure a turn an API error ended.
  on("classic.PermissionRequest", async ($, e, next) => {
    const t0 = Date.now();
    await log($, "classic.PermissionRequest", { tool: e.tool_name }, t0);
    return next(e);
  });

  on("classic.Notification", async ($, e, next) => {
    const t0 = Date.now();
    await log($, "classic.Notification", { kind: e.notification_type, message: String(e.message ?? "").slice(0, 80) }, t0);
    return next(e);
  });

  on("classic.StopFailure", async ($, e, next) => {
    const t0 = Date.now();
    await log($, "classic.StopFailure", { error: e.error, details: String(e.error_details ?? "").slice(0, 120) }, t0);
    return next(e);
  });

  on("turn.abort", async ($, e, next) => {
    const t0 = Date.now();
    await log($, "turn.abort", {}, t0);
    return next(e);
  });

  on("turn.complete", async ($, e, next) => {
    const t0 = Date.now();
    const usage = await $.session.usage().catch(() => null);
    await log(
      $,
      "turn.complete",
      {
        reason: e.reason,
        agentId: e.agentId,
        usage: e.usage,
        costUsd: usage?.cost?.totalUsd ?? usage?.cost,
        context: usage?.context,
        rateLimits: usage?.rateLimits,
      },
      t0,
    );
    return next(e);
  });

  on("session.stop", async ($, e, next) => {
    const t0 = Date.now();
    await log($, "session.stop", { isTurnRunning: e.isTurnRunning }, t0);
    return next(e);
  });

  on("session.end", async ($, e, next) => {
    const t0 = Date.now();
    await log($, "session.end", { reason: e.reason }, t0);
    return next(e);
  });
};
