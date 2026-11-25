# Hook-event & background-task envelope (CC 2.1.206 — empirically captured s668)

Two haiku `-p` penny-runs in a clean temp dir (`--output-format stream-json --verbose
--include-hook-events`, second run with a project `.claude/settings.json` defining
PostToolUse + Stop echo-hooks). This resolves the T483/s552 gate ("envelope undocumented").

## The envelope

Hook lifecycle events are `type:"system"` subtypes (NOT a separate top-level type):

```json
{"type":"system","subtype":"hook_started","hook_id":"<uuid>","hook_name":"PostToolUse:Bash","hook_event":"PostToolUse","uuid":"...","session_id":"..."}
{"type":"system","subtype":"hook_response","hook_id":"<uuid>","hook_name":"PostToolUse:Bash","hook_event":"PostToolUse","output":"hookran\n","stdout":"hookran\n","stderr":"","exit_code":0,"outcome":"success","uuid":"...","session_id":"..."}
```

Background tasks (run_in_background Bash / async subagents) are also `system` subtypes:

```json
{"type":"system","subtype":"task_started","description":"...","task_id":"...","task_type":"...","tool_use_id":"...","session_id":"..."}
{"type":"system","subtype":"task_notification","status":"completed","summary":"...","output_file":"...","task_id":"...","tool_use_id":"...","session_id":"..."}
```

Other 2.1.206 shapes captured: top-level `{"type":"rate_limit_event","rate_limit_info":...}`
(fires per request — MUST be a known type or the unknown-event warner spams);
`system/thinking_tokens {estimated_tokens, estimated_tokens_delta}` (live thinking gauge
candidate); `result` now carries `ttft_ms`, `time_to_request_ms`, `terminal_reason`,
`permission_denials`, `modelUsage`.

## The architectural consequence (measured, decisive)

**Hook events and task events are STREAM-ONLY — 0 occurrences in the transcript JSONL**
(checked both runs' `~/.claude/projects/...jsonl`). Therefore:

- **`-p` (stream-json) transport:** add `--include-hook-events` to spawn args → the one-parser
  observation model works (Stop/PostToolUse/Notification/Subagent* readable from the stream).
- **PTY transport (the daily default since s668):** the transcript tail can NEVER see these.
  Hook observation on PTY requires the hook-SCRIPT channel (the existing tiny_http:1436
  server — same pattern as PreToolUse, additional events registered in settings.json), or
  stays absent. This corrects the s552 recommendation: "one stream parser covers ~20 hook
  gaps" holds ONLY for `-p`.

StreamView rendering added s668: `task_started`/`task_notification` → system lines;
`hook_response` failures (exit≠0 / outcome≠success) → loud warning; successes silent.
