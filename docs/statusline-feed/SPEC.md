# B297 - The statusline feed: 5h / 7d usage and context from Claude Code itself

Agreed 2026-10-23 (owner: "fits, write the SPEC and go by the recommendation"). Supersedes the
T1775 tee (`rate-limits-<uuid>.json`, four fields) and closes B294 (the shim ran the user's own
statusLine for an output nobody sees) and B296 (`resets_at` arrives as epoch seconds, was parsed
as a string).

## In three sentences

Claude Code pipes one JSON to its statusLine command after every API response, and that JSON is
the only first-hand source of the 5h / 7d limits and the pane's context, model, effort, cost and
cache state, so the launcher's shim now stores that JSON whole, per session, and does nothing
else. The backend watches the folder and pushes each reading to the UI the moment it lands; the
top bar shows the newest reading across sessions with its reset times and a pace projection, and
the pane statusline prefers its own session's reading over the transcript-derived figures. The
transcript stays the fallback for sessions that carry no shim (attach, background, foreign) and
for the seconds between a resume and its first reply; the OAuth endpoint stays the marked fallback
for the limits.

## Sources, and why this one

| source | has | lacks | verdict |
| - | - | - | - |
| statusLine JSON (push, per session, 300 ms debounce, after each assistant message, `/compact`, `refreshInterval`, at `resets_at`) | `rate_limits` from the API headers, `context_window` (pct, size 200k / 1M, `current_usage`, null after `/compact`), `cost.total_cost_usd`, `model`, `effort.level`, `fast_mode`, `thinking`, `prompt_cache` (warm, `expires_at`, `hit_ratio`), `session_name`, `exceeds_200k_tokens` | nothing for `claude attach` / background sessions (they keep the flags they started with, B49) | **the feed** |
| transcript JSONL | usage + model per assistant row, for any session | limits, window size | fallback for ctx |
| OAuth usage endpoint | account 5h / 7d | consistency (measured: 69 % vs 46 % in one minute, `rate_limit_error`) | marked fallback for limits |
| OTel export, `/usage` screen parsing, reading CC's footer in the PTY | - | limits, or robustness | out |

## Backend (Rust)

1. **Shim** (`claude-launcher.exe --statusline-shim <uuid>`): read stdin, write
   `~/.claude-launcher/statusline/<uuid>.json` = `{ "at": <rfc3339>, "session_uuid", "payload": <CC's JSON verbatim> }`,
   atomically (write `<name>.tmp`, rename over). No child process of any kind (B293, B294). Exit 0
   always; a failure leaves the previous file. No stdout: with a statusLine configured Claude Code
   draws an empty row, which no launcher surface shows.
2. **Legacy**: the old `rate-limits-*.json` files are deleted at the next spawn (the existing prune
   hook); readings older than 7 days in the new folder are pruned there too.
3. **Reading** (`StatuslineReading`, serde, every field optional, absent = unknown, never zero):
   `at`, `session_uuid`, `age_seconds` (stamped at read from the file's mtime), `stale` (age > 3 min),
   `model { id, display_name }`, `context_window { used_pct, size, total_input, total_output, measured: bool }`
   (`measured` = `current_usage` not null), `cost_usd`, `effort`, `fast_mode`, `thinking`,
   `prompt_cache { warm, expires_at (rfc3339), hit_ratio }`, `session_name`, `exceeds_200k`,
   `rate_limits { five_hour { pct, resets_at }, seven_day { pct, resets_at } }`.
   `resets_at` / `expires_at` accept a number (Unix epoch seconds, the documented form) or a string
   (RFC 3339, the form measured on 2.1.278) and are stored as RFC 3339 strings.
4. **Watcher**: `notify` on the folder, 100 ms debounce, per changed file: parse, stamp age, emit
   `lc-statusline` `{ reading }` to the main window. Started with the app; a watcher that cannot
   start (platform error) degrades to the poll below, logged once.
5. **Commands**: `cc_statusline_readings()` -> all current readings (the initial load and the poll
   fallback); the top bar's limits are the newest reading that carries limits, taken from that list
   (B299 (5) removed `cc_rate_limits()`, a second walk of the same folder per tick).

## Frontend

6. **Store** `statuslineFeedStore`: `bySession[uuid] = reading`; `limitsHistory`: the last 24 h of
   `(at, five_pct, seven_pct)` across sessions, deduplicated by `at`. Fed by the
   `lc-statusline` event and the initial command; the top bar's 60 s tick refreshes it as a
   fallback (a file read, costs nothing).
7. **Top bar / corner gauge** (`resolveAppQuota`, `mergeCcRateLimits`): unchanged ranking (fresh CC
   > endpoint > stale CC, marked). New: `resets_at` populated (B296), so "resets in" shows; a
   **pace projection** for the 5-hour window from `limitsHistory` within the current window: a
   least-squares slope over readings spanning >= 5 min (else none), the projected instant of 100 %;
   when it falls before `resets_at` the gauge tone is at least yellow (red within 30 min) and the
   tooltip says "at this pace 100 % at HH:MM, reset HH:MM". The 7-day pace badge stays as it is.
8. **Pane statusline** (`PaneStatusline.tsx`, `statusline-bridge.ts`): for the pane's session uuid,
   a reading with `context_window.measured` gives ctx pct and window size (the transcript figure
   and `contextLimitForDisplay` apply only without one); `model.id` feeds `mainModel`, `effort.level`
   is the strongest effort source when present; the ctx tooltip shows `$<cost_usd>` (`$0.012` under
   10 cents, `$1.23` under $10, `$12.3` above) when the reading has it, the own credits otherwise
   (owner's pick 2026-10-23: dollars); the msg seat's "CACHE MISS" comes from
   `prompt_cache.warm == false` once caching was observed, and while `warm` is true the age colour
   never says cache-miss, whatever the clock says (the 1 h clock stays the fallback without a
   reading); the msg seat appears when a cache fact is known even before a request age is (a
   resumed pane before its first send), and its tooltip states the fact (warm + minutes to expiry,
   or cold). Visuals unchanged otherwise (no redesign).
9. **Stage 2, after a week of readings**: drop `ctxWindowModels` / the model-window table and the
   `[1m]` marker heuristic if the readings cover every spawned session's first reply; measured
   first, a separate backlog line.

## Sessions Mizar did not start (B767, D0081, 2026-12-02)

Claude Code's background sessions (and any terminal's) use the user's own statusLine, not the
per-spawn shim, so with the token request gone (D0078) their usage reached no one. Settings >
Interface "Usage from every session" (off by default; `statusline_global.rs`) puts Mizar in front
of the user's statusLine command in Claude Code's user `settings.json`:
`"<exe>" --statusline-global --echo | <the user's command>` (a command with its own `&`, `;`, `|`
goes in parentheses). The step prints its stdin unchanged for the user's command, which draws the
same line, and stores the reading under the session id Claude Code names, in the folder the feed
reads. The shell Claude Code runs the line in joins the two: Mizar starts no process (B293). No
statusLine of the user's: the step alone, printing nothing. Only the command's string is edited
(byte for byte back on off); a copy of the file goes to `<state dir>/claude-settings.backup.json`
before each write; a test build (the audit twin) refuses unless Claude Code's folder is isolated;
at start, a step naming a program that is gone is pointed at the running Mizar.

## Verification

- Rust: `cargo test --lib statusline_shim` - parse of the docs' sample payload (epoch `resets_at`,
  1M window, `current_usage` null, `prompt_cache`), the string form, atomic write + rename, the
  newest-with-limits pick, legacy prune, the B293 no-child guard.
- TS: store merge and history dedup; projection math (no slope under 5 min span, falling usage =
  no projection, 100 % before / after reset); `buildStatusline` with and without a reading; the
  dollars label; cache-miss from the fact vs the clock.
- Gate states, both themes, a narrow pane: pane statusline with a reading (1M window, $ cost, cold
  cache), top bar with a projection before reset (yellow) and within 30 min (red), corner gauge
  with reset times.
- Live measurement (what Claude Code draws, allowed): the window watcher counts 0 cmd.exe windows;
  the folder shows one file per live session, rewritten after each reply.

## Built (2026-10-23)

Backend `statusline_shim.rs` + `statusline_feed.rs` (17 + 10 tests); frontend
`src/lib/ipc/statusline-feed.ts`, `src/stores/statuslineFeedStore.ts`, `src/lib/limits-pace.ts`,
`use-usage-quota.ts` (push + fallback tick + `useFiveHourPace`), `app-quota.ts` (pace on the 5h
gauge), `statusline-bridge.ts` (`PaneReading`), `PaneStatusline.tsx`; tests `*.b297.test.ts` (22);
gate `53-b297-statusline-feed.mjs` (pane dark / light-narrow, pace yellow / red). Stage 2 (§ 9) is
B298.

## Out of scope

A separate small shim binary (measure the 27 MB exe's shim-mode start first; a backlog line if it
costs more than ~50 ms), the autocompact threshold (not in the payload; to measure), any visual
redesign of the bars.
