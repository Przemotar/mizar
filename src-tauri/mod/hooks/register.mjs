// B618: Mizar's own mod. Mizar starts each of its sessions with `claude --plugin-dir <this folder>`
// (kept by a background session's wake); nothing is installed under ~/.claude. It observes and
// changes nothing: every hook passes `next(e)` through, and the moments Mizar reads from it are
// appended to <this folder>/out/<session id>.jsonl, which Mizar watches:
//   - `permission`: the permission prompt actually put to the person (classic.PermissionRequest:
//     measured, a `tool.check` ask is not one in auto mode), with the call it asks about;
//   - `tool.done`: a call finished (the prompt about it is settled);
//   - `turn.complete`: how a turn ended (answer, aborted, refusal, error), and whose turn it was;
//   - `session.start`: the session runs with the mod.
// The engine's file API writes whole files, so the newest lines are kept in memory and rewritten.

const KEEP = 40;
const FIELD_CAP = 200_000;

let file = null;
let lines = [];
/** B799: the session the buffered lines belong to. */
let startedFor = null;
let writing = Promise.resolve();

async function where($) {
  if (file) return file;
  const id = await $.session.id().catch(() => "unknown");
  file = `${$.plugin.root}/out/${id}.jsonl`;
  return file;
}

/** A tool input as it can travel: long strings cut, so one huge Write does not fill the file. */
function bounded(v) {
  if (typeof v === "string") return v.length > FIELD_CAP ? v.slice(0, FIELD_CAP) : v;
  if (Array.isArray(v)) return v.map(bounded);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bounded(x)]));
  return v;
}

async function log($, ev, fields) {
  lines.push(JSON.stringify({ t: Date.now(), ev, ...fields }));
  if (lines.length > KEEP) lines = lines.slice(-KEEP);
  const path = await where($);
  const text = lines.join("\n") + "\n";
  writing = writing.then(() => $.fs.write(path, text)).catch(() => {});
  return writing;
}

export const register = (on) => {
  // the session runs with the mod: its readers can be trusted for this session
  on("session.start", async ($, e, next) => {
    // B799 (2.1.334: a plugin's SessionStart can fire twice in one session): only a NEW session (a
    // /clear's) starts its own file; a repeated start keeps the lines Mizar may not have read yet
    const id = await $.session.id().catch(() => "unknown");
    if (id !== startedFor) {
      startedFor = id;
      file = null;
      lines = [];
    }
    await log($, "session.start", { source: e.source });
    return next(e);
  });

  on("classic.PermissionRequest", async ($, e, next) => {
    await log($, "permission", { tool: e.tool_name, input: bounded(e.tool_input), useId: e.tool_use_id });
    return next(e);
  });

  on("tool.call", async ($, e, next) => {
    const ran = await next(e);
    await log($, "tool.done", { tool: e.tool });
    return ran;
  });

  on("turn.complete", async ($, e, next) => {
    await log($, "turn.complete", { reason: e.reason, agent: e.agentId ?? null, durationMs: e.durationMs });
    return next(e);
  });
};
