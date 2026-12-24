// s691: TS mirror of Rust `to_cli_model` (model.rs) — the live `/model` switch must send the
// SAME CLI-valid id the spawn path uses. The UI carries short ids ("sonnet-4-6", "[1m]" hints);
// the claude TUI/CLI accepts only bare aliases (opus/sonnet/haiku) or full "claude-*" names —
// a short id sent raw yields "Model 'sonnet-4-6' not found" (user-caught s691 22:51).

export function toCliModelId(id: string): string | null {
  let s = id.trim();
  if (s.endsWith("[1m]")) s = s.slice(0, -4).trim();
  if (!s) return null;
  if (s.toLowerCase() === "auto") return null; // auto = no explicit model (CLI default)
  // Bare family aliases the CLI accepts (`claude --help`: "an alias for the latest model (e.g.
  // 'fable', 'opus', or 'sonnet')"). "fable" was missing → the picker sent "claude-fable",
  // which the CLI rejects ("Model 'claude-fable' not found", user-caught s811).
  if (s.startsWith("claude-") || s === "opus" || s === "sonnet" || s === "haiku" || s === "fable" || s === "default") return s;
  return `claude-${s}`;
}
