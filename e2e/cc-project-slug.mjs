// Claude Code stores a project's transcripts in `~/.claude/projects/<slug>/`, where the slug is the
// project's absolute path with EVERY non-alphanumeric character replaced by "-".
// Measured on Windows (s850): `C:\Users\u\.claude-launcher\accept-project-41800` →
// `C--Users-u--claude-launcher-accept-project-41800`. The earlier per-probe copies replaced only
// "/" and ".", which is right on POSIX and leaves "\" and ":" in the name on Windows.
export function ccProjectSlug(absPath) {
  return absPath.replace(/[^a-zA-Z0-9]/g, "-");
}
