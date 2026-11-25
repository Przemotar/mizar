# Launcher ↔ orchestration integration — surface analysis (read-only note)

Status: **ANALYSIS / read-only** (autonomous stream S6, run `2026-06-13_20-16-38`, T757 contract task #3).
Document, do NOT build. Pair-read with the orchestrator-side analysis (stream S4 / task #7) and
`docs/multi-session-monitoring-ux.md` (in-app monitoring — complementary, different concern).

## Why this note exists

End-state: the launcher is the one session runner. An **orchestrator** (any external
spawn-and-verify tool) should be able to
**spawn sessions INTO a running launcher** and have the launcher's grid **show only the live ones** —
instead of the orchestrator spawning bare `claude` PTYs in scattered terminals / worktrees that the
user can't see at a glance.

This note answers ONE question: **what surface would the launcher have to expose for that to work,
and what already exists vs. what is missing?** It is grounded in a read of `src-tauri/src/lib.rs`
(39 `#[tauri::command]`s) + the frontend stores — not aspiration.

## 1. How the launcher is controlled TODAY — entirely in-process Tauri IPC

Every control path is `webview → invoke(command) → Rust`, plus `Rust → emit(event) → webview`.
There is **no external control channel** (no socket the user/another process drives, no CLI verb, no
deep-link). The registered Tauri plugins are `log / fs / dialog / store / shell / notification` —
notably **NOT** `single-instance`, `deep-link`, or `cli`. Consequence: launching
`claude-launcher.exe` a second time spawns a **second, independent instance** (no dedup, no "route
this to the already-running window").

### 1a. The spawn surface (rich, but IPC-only)

```rust
spawn_session(agent_id: String, overrides: Option<SessionOverrides>) -> Result<SessionInfo, String>
spawn_session_pty(...)  // same, transport="pty" branch
```

`SessionOverrides` is already expressive enough for an orchestrator to fully specify a session:
`permission · effort · model · fallback_model · view_mode · resume_uuid · working_dir_override ·
system_prompt_file · transport`. `SessionInfo { session_id, agent_id, working_dir, spawned_at }` is
returned. **This is exactly the payload an orchestrator-spawn request needs** — it just isn't
reachable from outside the webview.

Agents come from `agents-config.yaml` (`list_agents`). An orchestrator spawning ad-hoc work that is
NOT a pre-configured agent would need either (a) a transient/ephemeral-agent spawn path, or (b) a
generic "spawn in `working_dir` X with prompt Y" verb. Today only the agent-id path exists.

### 1b. The event surface (Rust → webview only)

Per-session and app-global Tauri events, all emitted to the **frontend webview**, none exposed
externally:

| event | scope | carries |
|---|---|---|
| `claude-stream:{uuid}` | per session | stdout NDJSON (stream-json transport) |
| `claude-pty-activity:{uuid}` | per session | PTY activity/status (off-`-p` transport) |
| `claude:ask-user-question` | app | an AskUserQuestion menu surfaced for the modal |
| `claude:observability-event` | app | turn/observability telemetry |
| `hook:permission-request` | app | a permission prompt from the hook server |

For an orchestrator to *observe* sessions (done / waiting-on-input / errored) it would need these (or
a digest of them) over an external channel, OR poll an enumeration endpoint (§2).

### 1c. The session state machine

`SessionState { Active, PausedExternal, Crashed }` (`lib.rs`). **`PausedExternal` is a precedent
worth reusing**: Phase 7.5 already models "an external owner (an external Windows Terminal running
`claude --resume <uuid>`) temporarily owns this session; the launcher pauses writes." An
orchestrator-owned session is conceptually the same shape — the launcher already knows how to *yield*
a session to an external owner and reclaim it. The lifecycle (`open_external_resume` /
`close_secondary_terminal`) is the closest existing analogue to "hand a session between the launcher
and another controller."

## 2. The active-session tracking problem — split-brain, no live enumeration over IPC

"Show only the active ones in the grid" requires a single authoritative answer to *"which sessions
are live right now?"*. Today there are **three** partial sources and **none** is exposed as a clean
live-session list over IPC:

1. **Rust `SessionRegistry`** = `Mutex<HashMap<uuid, Arc<Mutex<SessionHandle>>>>` — the *authoritative
   live-process registry*. Insert on spawn (`lib.rs:1309` / `:1661`), remove on `close_session`
   (`:2117`). **But no command reads it out.** There is `interrupt_session` / `write_session` /
   `close_session` (which look a session up by id) — and nothing that returns the *set* of ids.
2. **Frontend `tabsStore`** (localStorage-persisted) — the UI's notion of open panes/tabs +
   `Tab.status: spawning|ready|ended|error`. This is what the grid actually renders, but it is
   frontend-only state, invisible to any external process and not guaranteed to match the Rust
   registry after a crash/respawn.
3. **`list_resumable_sessions`** — **disk-based** (scans `~/.claude/projects/**.jsonl`), returns
   *resumable* (historical) sessions sorted by last activity. This is NOT "currently live" — it
   includes every past session. Using it to answer "what's active" would be wrong.

**Gap G2: there is no `list_active_sessions()` IPC** returning the live `SessionRegistry` contents
(id + agent + working_dir + state + spawned_at). This is the single most useful additive command for
BOTH an external orchestrator AND the in-app grid (the grid currently infers liveness instead of
asking the backend).

## 3. What's missing for external orchestration — three surfaces

- **G1 — external control channel.** No way for a separate process to reach a *running* launcher.
  In-process IPC only; no single-instance routing.
- **G2 — live-session enumeration.** `SessionRegistry` is internal; no IPC/endpoint returns it (§2).
- **G3 — spawn-into-running-instance.** `spawn_session` is webview-only; an orchestrator can't
  request a spawn without already being inside the webview.

## 4. Recommended minimal surface (concrete, additive, leverages what exists)

**The launcher already runs a localhost HTTP server.** `start_hook_server` (`lib.rs:2392`, wired at
`:4843`) binds `tiny_http` on `127.0.0.1:1436` (`HOOK_PORT`) in a background thread and routes by URL
path — today only `/hook/permission-request`. **This is the natural vehicle for an external control
surface**: add routes to the SAME server rather than introduce a new transport.

Two important free properties of the existing server:
- **The port bind doubles as a single-instance signal.** A second launcher fails to bind 1436 and
  logs+exits the hook thread (`:2403`). So "is a launcher already running?" ≈ "is 1436 bound?" — an
  orchestrator can probe the port before deciding to spawn a new instance vs. drive the existing one.
- **It is already localhost-only**, so the blast radius of a control API is the local machine.

### Proposed additive endpoints (on the existing `127.0.0.1:1436` server)

| route | verb | body / returns | maps to |
|---|---|---|---|
| `/orchestrator/health` | GET | `{ version, pid, sessions: N }` | single-instance probe |
| `/orchestrator/sessions` | GET | `[{ session_id, agent_id, working_dir, state, spawned_at }]` | **G2** — reads `SessionRegistry` (the same data the in-app grid wants) |
| `/orchestrator/spawn` | POST | `SessionOverrides + agent_id`(or ephemeral spec) → `SessionInfo` | **G3** — thin wrapper over the existing `spawn_session` core |
| `/orchestrator/close` | POST | `{ session_id }` → `204` | wraps `close_session` |

Notes:
- **Refactor-shape that makes this cheap:** factor the *body* of `spawn_session` / `close_session` /
  a new `list_active_sessions` into plain functions that take `&SessionRegistry` + `&AppHandle`, so
  BOTH the `#[tauri::command]` (webview) and the new HTTP handler call the same core. No logic
  duplication; the command becomes a 2-line shim. (Sister precedent: `build_base_args` was extracted
  exactly so it is unit-testable independent of the spawn command.)
- **G2 first, even without external control.** Add `list_active_sessions` as a normal
  `#[tauri::command]` first — it independently improves the in-app grid (ask the backend for liveness
  instead of inferring from `tabsStore`), and it is the data the HTTP route would serve. Lowest-risk,
  highest-leverage single step.
- **Auth:** localhost-only is the current trust boundary (the hook server has no auth either). If the
  control surface ever does anything destructive, gate it with a per-run token written to a file the
  orchestrator and launcher both read (the orchestrator already owns the spawn line; a shared secret
  in the run's worktree is natural). Spawn/close are not more dangerous than what the user does in-UI,
  so a token is a *nice-to-have*, not a blocker — but note it explicitly so it isn't forgotten.

### Grid "show only active"

With `/orchestrator/sessions` (or the `list_active_sessions` command), the grid filters to
`state == Active|PausedExternal` and reconciles `tabsStore` against the authoritative registry on
mount + on a lightweight poll/event. The MiniMap + per-pane status (`docs/multi-session-monitoring-ux.md`)
already render liveness; this just makes the *source of truth* the backend registry, which also fixes
the split-brain after a crash/respawn.

## 4b. Validation against Tauri's official plugins (research, s421)

The §4 recommendation (extend the localhost server) was cross-checked against how the Tauri 2
ecosystem actually solves "talk to a running desktop instance." Two official plugins exist and the
launcher registers **neither** (current plugins: log / fs / dialog / store / shell / notification):

- **`tauri-plugin-single-instance`** — registered FIRST, its closure receives the `argv` (+ cwd) of any
  SECOND launch attempt, in the already-running instance, instead of starting a new process. This is the
  OS-native answer to **G1/G3**: an orchestrator "spawns into the launcher" by launching the binary with
  spawn args; the running instance's closure handles them. (Also fixes the current "second launch = second
  independent instance" gap directly.)
- **`tauri-plugin-deep-link`** — integrates with single-instance: on Windows/Linux the OS delivers a
  `claude-launcher://spawn?agent=X&dir=Y`-style URL as a CLI arg to a new process, which single-instance
  forwards to the running instance's `on_open_url`/argv closure. A clean URL grammar for spawn intents.

**Refined recommendation — combine, don't pick one** (each covers a gap the other can't):
- **single-instance (+ optional deep-link)** = the SPAWN / "route a launch into the running app" channel
  (G1 + G3). Fire-and-forget, OS-native, no port. But argv-passing is one-way — it gives the orchestrator
  no way to *read back* state.
- **the existing `tiny_http` server, extended with `/orchestrator/sessions`** = the QUERY / ENUMERATION
  channel (G2). A separate orchestrator process needs to *read* "which sessions are live" + get results
  back; argv can't return data, an HTTP GET can.

So the strongest minimal design is: add single-instance (closure → call the same `spawn_session_core`)
for spawn-in, AND `list_active_sessions` exposed both as a Tauri command (in-app grid) and a
`/orchestrator/sessions` route on the existing hook server (external read-back). The §6 "smallest next
step" still holds — ship `list_active_sessions` first; single-instance is the second, independent step.

Sources: [Single Instance | Tauri](https://v2.tauri.app/plugin/single-instance/) ·
[Deep Linking | Tauri](https://v2.tauri.app/plugin/deep-linking/) ·
[tauri-plugin-deep-link](https://github.com/tauri-apps/tauri-docs/blob/v2/src/content/docs/plugin/deep-linking.mdx).

## 5. Invariants the integration must NOT break

- **Orchestrator-consumed surfaces are additive + tolerant-reader.** Any shape an orchestrator reads changes additively; a breaking change goes
  through a transition task, never a flag-day. A new endpoint / command is additive — safe. Changing
  `SessionInfo`'s shape is NOT — extend, don't rename.
- **One server, one port.** Don't add a second listener; extend `handle_hook_request`'s routing. The
  404 fall-through already exists for unknown paths.
- **`spawn_session` stays the single spawn core.** Both transports (stream-json + PTY) already funnel
  through it; the HTTP route must not become a third spawn path that drifts (the `--model`/`--effort`
  silent-drop bugs were exactly "a second spawn path that forgot a flag" — KNOWN_ISSUES Resolved
  s263/s269).
- **No new global mutable state.** `SessionRegistry` is already the registry; the HTTP handler reads
  it through the same `Arc`/`State` the commands use.

## 6. Smallest next step (if/when build is greenlit — NOT this run)

1. `list_active_sessions() -> Vec<SessionInfo+state>` as a `#[tauri::command]` reading
   `SessionRegistry` (+ cargo test that it reflects insert/remove). Pure in-app win, zero external
   surface. **Do this first regardless of orchestration.**
2. Extract `spawn_session_core` / `close_session_core` taking `&SessionRegistry`.
3. Add the four `/orchestrator/*` routes to the existing `tiny_http` server, each a thin call into
   the cores.
4. Orchestrator probes `/orchestrator/health` → drives existing instance, or spawns one then waits
   for the port.

Effort estimate: step 1 ≈ 1h (command + test + grid wiring is separate); steps 2-4 ≈ half-day
interactive (HTTP handler + integration test + the orchestrator-side client in S4's scope).

— End of read-only note. Owner of any future build: the orchestrator-spawn primitive
(`docs/orchestrator-spawn-verify-primitive.md`) + this launcher. Hand to S4 / task #7.
