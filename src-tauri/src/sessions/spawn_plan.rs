//! What a spawn runs: the claude command line and environment, the working folder, the nesting env scrub.
//! B83: split out of `sessions.rs`; every item is re-exported from `crate::sessions`.

use super::*;

/// T1415: Claude Code's nesting / identity markers (CLAUDECODE, CLAUDE_CODE_CHILD_SESSION, the
/// parent's CLAUDE_CODE_SESSION_ID, ...). A launcher started from inside a CC session (`pnpm tauri
/// dev` in an agent's terminal) passed them on, and the child then NEVER WROTE ITS OWN TRANSCRIPT,
/// which blinds the pane. Scrubbed from the child env; auth, PATH and config stay.
pub(crate) const CC_NESTING_ENV: [&str; 6] = [
    "CLAUDECODE",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_PROJECT_DIR",
    "CLAUDE_EFFORT",
];

pub(super) fn is_cc_nesting_env(key: &str) -> bool {
    CC_NESTING_ENV.contains(&key)
}

/// B418 (7): the launcher's own arming switch. `LC_AUDIT_DRIVER` unlocks the `/ui/*` driver; it is
/// not the child's business, and a `claude` that inherits it hands it on to every tool, hook and
/// nested launcher it starts. `LC_HOOK_PORT` is NOT scrubbed: tools inside a session may find the
/// server through it, and a port is no secret.
/// B476: the same for the DevTools switches: a child has no business opening that port.
pub(crate) const LAUNCHER_PRIVATE_ENV: [&str; 4] = [
    "LC_AUDIT_DRIVER",
    "MIZAR_CDP_PORT",
    "COORBIT_CDP_PORT",
    "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
];

/// Everything scrubbed from a spawned `claude`: the CC nesting markers and the launcher's own switches.
pub(super) fn is_scrubbed_child_env(key: &str) -> bool {
    is_cc_nesting_env(key) || LAUNCHER_PRIVATE_ENV.contains(&key)
}

/// I0008: the scrubbed keys, in order; and a one-off command (`claude update`, `claude mcp`, a
/// worktree's setup shell) with them removed, as a session's `claude` has them.
pub(crate) fn scrubbed_child_env() -> impl Iterator<Item = &'static str> {
    CC_NESTING_ENV.iter().chain(LAUNCHER_PRIVATE_ENV.iter()).copied()
}
pub(crate) fn scrub_child_env(cmd: &mut std::process::Command) {
    scrubbed_child_env().for_each(|k| _ = cmd.env_remove(k));
}

/// B344: the launcher's environment as `String` pairs for `SpawnInputs::parent_env`.
/// `std::env::vars()` PANICS on a non-UTF-8 name or value; such an entry is skipped with one log
/// line instead (the child still inherits it: portable-pty starts from the full OS environment).
pub(crate) fn utf8_env_snapshot(
    vars: impl IntoIterator<Item = (std::ffi::OsString, std::ffi::OsString)>,
) -> Vec<(String, String)> {
    vars.into_iter()
        .filter_map(|(key, value)| match (key.into_string(), value.into_string()) {
            (Ok(k), Ok(v)) => Some((k, v)),
            (key, _) => {
                let name = match key {
                    Ok(k) => k,
                    Err(raw) => raw.to_string_lossy().into_owned(),
                };
                log::warn!("spawn env: {name:?} is not valid UTF-8 - left out of the spawn plan");
                None
            }
        })
        .collect()
}

pub(super) fn pty_identity_args(resuming: bool, session_uuid: &str) -> [String; 2] {
    if resuming {
        ["--resume".into(), session_uuid.into()]
    } else {
        ["--session-id".into(), session_uuid.into()]
    }
}

/// Everything the claude spawn needs, already resolved from config/filesystem by the caller.
/// Data only, so `build_claude_spawn` stays pure and the argv can be pinned by tests.
#[derive(Debug, Clone)]
pub(crate) struct SpawnInputs {
    pub claude_path: PathBuf,
    pub resuming: bool,
    pub session_uuid: String,
    /// Raw permission value (override → agent default); mapped by `permission_args`.
    pub permission: String,
    pub cli_model: Option<String>,
    pub cli_effort: Option<String>,
    pub cli_fallback_model: Option<String>,
    /// Already resolved to an absolute path AND confirmed to exist; `None` = flag not emitted.
    pub system_prompt_file: Option<String>,
    /// T1902: pass the file with `--append-system-prompt-file` instead of `--system-prompt-file`.
    pub system_prompt_append: bool,
    pub working_dir: PathBuf,
    /// Snapshot of the launcher's own environment (`utf8_env_snapshot(std::env::vars_os())`).
    pub parent_env: Vec<(String, String)>,
    /// Enriched PATH to force on the child (non-Windows); `None` = inherit the parent's.
    pub path_override: Option<String>,
    /// T1775: this binary's own path, so Claude Code's `statusLine` can point at the shim that tees
    /// its `rate_limits`. `None` = no `--settings` flag: the user's statusline stands and the bar
    /// falls back to the endpoint, marked.
    pub shim_exe: Option<String>,
    /// B49: CC keeps the resumed session in its background under this job id, so the spawn is
    /// `claude attach <job>` (`--resume` exits 1); the background process keeps its own settings.
    pub attach_job: Option<String>,
    /// B104: `Some(name)` = `--remote-control <name>` (claude.ai/code, the phone app); `None` = no
    /// flag. An attach keeps the background session's own setting.
    pub remote_control: Option<String>,
    /// B419 (4): the token files and the outside-bypass setting this session must not read or
    /// write (`spawn_policy`); empty = no deny rules. Rides the same `--settings` as the shim.
    pub protected_files: crate::spawn_policy::ProtectedFiles,
    /// B419 review 2: an outside spawn while "Let local tools start sessions that skip permissions"
    /// is off: `disableBypassPermissionsMode`, so Claude Code's `defaultMode` cannot reach bypass.
    pub lock_bypass: bool,
    /// B618: Mizar's own mod folder (`mizar_mod`), passed as `--plugin-dir`; `None` = no mod (the
    /// screen readers carry the pane). An attach keeps the background session's own flags.
    pub mod_dir: Option<String>,
    /// B623: the program Claude Code's exit hint names (`CLAUDE_CODE_RESUME_HINT_COMMAND`), so it
    /// reads `mizar --resume <id>`; `None` = Claude Code's own hint (no such command on PATH).
    pub resume_hint: Option<String>,
    /// B780: Mizar's folder of dropped copies (B772): a `Read` allow rule in the per-spawn settings, so
    /// a file dropped from a guarded folder is read without Claude Code's "outside the project" card.
    /// (Not `--add-dir`: MEASURED on 2.1.334 it asks at every start "Adding a new directory … No,
    /// exit / Yes, add it", with No under the caret.)
    pub drops_dir: Option<String>,
    /// B789: the QA runner's isolation - `--setting-sources` for the audit twin's sessions only, so a
    /// case runs without the owner's own hooks and settings (`qa_setting_sources`).
    pub setting_sources: Option<String>,
}

/// B789: `LC_QA_SETTING_SOURCES` (set by e2e/qa-run.mjs when it starts the twin) as Claude Code's
/// `--setting-sources`, never for the shipped Mizar, and only a list of user / project / local.
pub(crate) fn qa_setting_sources(shipped: bool, value: Option<&str>) -> Option<String> {
    let v = value?.trim();
    if shipped
        || v.is_empty()
        || !v
            .split(',')
            .all(|s| matches!(s.trim(), "user" | "project" | "local"))
    {
        return None;
    }
    Some(v.to_string())
}

/// The exact spawn to perform: applied to `CommandBuilder` verbatim, in this order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SpawnPlan {
    pub program: PathBuf,
    pub args: Vec<String>,
    /// Keys to `env_remove` BEFORE the env below is applied (portable-pty inherits the parent
    /// env, so removal is the only thing that actually unsets a var).
    pub env_remove: Vec<String>,
    pub env: Vec<(String, String)>,
    pub cwd: String,
}

/// T1902: only the exact value "append" appends; absent or anything else is Replace.
pub(crate) fn is_append_mode(mode: Option<&str>) -> bool {
    mode == Some("append")
}

/// The one system-prompt flag a spawn carries: Append adds to Claude Code's own prompt, Replace
/// swaps it out. Never both.
pub(crate) fn system_prompt_flag(append: bool) -> &'static str {
    if append {
        "--append-system-prompt-file"
    } else {
        "--system-prompt-file"
    }
}

/// Assemble the interactive `claude` spawn (argv + env + cwd). Pure (no filesystem, process env or
/// logging), so the tests pin the argv the launcher really uses. Interactive: deliberately NO `-p` /
/// `--input-format` / `--output-format` (fence ①).
pub(crate) fn build_claude_spawn(inputs: &SpawnInputs) -> SpawnPlan {
    let mut args: Vec<String> = Vec::new();
    if let Some(job) = &inputs.attach_job {
        // `claude attach` takes the id only (2.1.287 usage: `claude attach <id>`); the session it
        // opens was started with its own flags.
        args.push("attach".into());
        args.push(job.clone());
    } else {
        claude_session_args(inputs, &mut args);
    }
    let mut env: Vec<(String, String)> = inputs
        .parent_env
        .iter()
        .filter(|(key, _)| !is_scrubbed_child_env(key))
        .map(|(key, value)| (key.clone(), sanitize_env_for_windows(key, value)))
        .collect();
    build_plan_env(inputs, &mut env);
    // B614: an AppImage's own variables and library paths are not the child's (Linux)
    let appimage = super::appimage_env::apply_appimage_fix(&mut env);
    SpawnPlan {
        program: inputs.claude_path.clone(),
        args,
        env_remove: scrubbed_child_env().map(str::to_string).chain(appimage).collect(),
        env,
        cwd: inputs.working_dir.to_string_lossy().into_owned(),
    }
}

/// B518 (the maintainer's pick 2026-11-17; MEASURED on Claude Code 2.1.326): a new session starts in Claude
/// Code's own background - the same argv with `--bg` - and the pane shows it through `claude attach`.
/// `--bg` ignores `--session-id` ("--bg manages the session id"), so a new session's id pair is
/// dropped and the id is read back from Claude Code; a resume keeps `--resume <uuid>` (it continues
/// that session in the background under the same id). Every other flag Mizar passes was measured
/// to reach the background session: model, effort, permission mode, fallback model, `--settings`
/// (the status line, with our environment), the system prompt flag, `--remote-control`.
///
/// B538 (owner 2026-11-18: "why do the sessions Mizar starts move to a worktree?"): Claude Code
/// tells a background session to isolate into a git worktree before its first edit and refuses
/// edits in the checkout until it does (2.1.327: the "Background Session" prompt, isolation
/// "worktree-before-edits"). A session Mizar starts is his ordinary session that happens to run
/// in the background, so it works in place, as before B518: `worktree.bgIsolation: "none"` joins the
/// per-spawn `--settings` object (measured to reach the background session), and the start also
/// carries `CLAUDE_BG_ISOLATION=none` ([`BG_ISOLATION_ENV`]), which Claude Code reads first.
pub(crate) fn background_start_args(args: &[String], resuming: bool) -> Vec<String> {
    let mut out = Vec::with_capacity(args.len() + 3);
    let mut i = 0;
    let mut settings_at = None;
    while i < args.len() {
        if !resuming && args[i] == "--session-id" {
            i += 2;
            continue;
        }
        if args[i] == "--settings" && i + 1 < args.len() {
            settings_at = Some(out.len() + 1);
        }
        out.push(args[i].clone());
        i += 1;
    }
    match settings_at {
        Some(at) => out[at] = with_in_place_isolation(&out[at]),
        None => {
            out.push("--settings".into());
            out.push(with_in_place_isolation("{}"));
        }
    }
    out.push("--bg".into());
    out
}

/// B597 (the maintainer's question 2026-11-22, MEASURED on 2.1.330 with Haiku): a background session keeps the
/// options it was started with (`~/.claude/jobs/<job>/state.json`, `respawnFlags`), and
/// `claude --bg --resume <id>` with ANY flag starts a COPY under a new id ("keeps its own saved
/// options, so the flags you passed started a copy"); with none it wakes that session under the
/// same id ("woke session ... with its saved options"). A plain session resumed with flags keeps its
/// id. So a resume of a background session with nothing chosen for this launch passes only this.
pub(crate) fn background_wake_args(uuid: &str) -> Vec<String> {
    vec!["--resume".into(), uuid.into(), "--bg".into()]
}

/// B538: Claude Code's variable for a background session's isolation (`none` = edit in place).
pub(crate) const BG_ISOLATION_ENV: (&str, &str) = ("CLAUDE_BG_ISOLATION", "none");

/// B538: the `--settings` object with `worktree.bgIsolation: "none"` (other `worktree` keys kept);
/// a value that is not a JSON object is left as it is.
fn with_in_place_isolation(settings: &str) -> String {
    let Ok(serde_json::Value::Object(mut m)) = serde_json::from_str::<serde_json::Value>(settings) else {
        return settings.to_string();
    };
    let wt = m
        .entry("worktree")
        .or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()));
    if let serde_json::Value::Object(w) = wt {
        w.insert("bgIsolation".into(), "none".into());
    }
    serde_json::Value::Object(m).to_string()
}

/// B518: the job id `claude --bg` prints ("backgrounded · 12c9758e · name (idle — send a prompt to
/// start)"); the job id is the first 8 hex digits of the session's uuid.
pub(crate) fn parse_background_job(output: &str) -> Option<String> {
    const MARK: &str = "backgrounded · ";
    let at = output.find(MARK)?;
    let job: String = output[at + MARK.len()..]
        .chars()
        .take_while(|c| c.is_ascii_hexdigit())
        .collect();
    (job.len() >= 8).then_some(job)
}

/// The argv of a `claude` that starts or resumes the session itself (everything but B49's attach).
pub(super) fn claude_session_args(inputs: &SpawnInputs, args: &mut Vec<String>) {
    args.extend(pty_identity_args(inputs.resuming, &inputs.session_uuid));
    args.extend(permission_args(&inputs.permission));
    // B104: launcher sessions were missing from Remote Control. MEASURED on 2.1.295:
    // `--remote-control <name>` with `--session-id` opens an interactive session with its
    // claude.ai/code link. Always WITH a name, so the optional value never swallows the next token.
    if let Some(name) = inputs.remote_control.as_deref().filter(|n| !n.trim().is_empty()) {
        args.push("--remote-control".into());
        args.push(name.to_string());
    }
    if let Some(m) = &inputs.cli_model {
        args.push("--model".into());
        args.push(m.clone());
    }
    if let Some(e) = &inputs.cli_effort {
        args.push("--effort".into());
        args.push(e.clone());
    }
    if let Some(fm) = &inputs.cli_fallback_model {
        args.push("--fallback-model".into());
        args.push(fm.clone());
    }
    // T1775: CC's own `rate_limits` feed the top bar: a PER-SPAWN `--settings` override (the user's
    // settings file untouched) points its statusLine at this binary in shim mode, which tees the
    // figures and runs the user's own statusLine with the same stdin.
    // B419 (4): the same object carries the deny rules for the control-token files.
    args.extend(crate::statusline_shim::settings_args(
        inputs.shim_exe.as_deref(),
        &inputs.session_uuid,
        crate::spawn_policy::spawn_settings(
            &inputs.protected_files,
            inputs.lock_bypass,
            inputs.drops_dir.as_deref(),
        )
        .as_ref(),
    ));
    if let Some(sp) = &inputs.system_prompt_file {
        args.push(system_prompt_flag(inputs.system_prompt_append).into());
        args.push(sp.clone());
    }
    // B618: measured on 2.1.332 to reach a `--bg` session and to stay in its respawnFlags (a wake
    // keeps it); nothing is installed under ~/.claude.
    if let Some(dir) = &inputs.mod_dir {
        args.push("--plugin-dir".into());
        args.push(dir.clone());
    }
    if let Some(src) = &inputs.setting_sources {
        args.push("--setting-sources".into());
        args.push(src.clone());
    }
}

/// The env additions every spawn carries, after the inherited (scrubbed) values.
pub(super) fn build_plan_env(inputs: &SpawnInputs, env: &mut Vec<(String, String)>) {
    if let Some(path) = &inputs.path_override {
        env.push(("PATH".into(), path.clone()));
    }
    // s842 obs 23: the terminal type is OURS to declare (xterm.js is on the other end); a Finder-
    // opened `.app` inherits no TERM. MEASURED with the raw tap: ZERO SGR colour sequences in a direct
    // boot vs 27/KB under tmux; 33/KB with this line. Pushed after the inherited values, so it wins.
    env.push(("TERM".into(), crate::tmux_host::PANE_TERM.to_string()));
    // B186 (owner 2026-10-14): Claude Code 2.1.299 compacts a conversation left idle ~54 min from
    // 200K tokens; launcher sessions start at 400K. A value he set himself (the environment the
    // launcher was started from, or `env` in Claude Code's settings.json, which CC applies over
    // the process env) wins.
    if !inputs.parent_env.iter().any(|(k, _)| k == IDLE_COMPACT_ENV) {
        env.push((IDLE_COMPACT_ENV.into(), IDLE_COMPACT_MIN_TOKENS.into()));
    }
    env.push(("CLAUDE_LAUNCHER_SESSION".into(), "1".into()));
    // B623: the exit hint names the way back into Mizar (sessions/resume_hint.rs)
    super::resume_hint::push_resume_hint(inputs.resume_hint.as_deref(), &inputs.parent_env, env);
}

/// B186: Claude Code's idle-compaction threshold (2.1.299), and the launcher's default for it.
pub(crate) const IDLE_COMPACT_ENV: &str = "CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS";
pub(crate) const IDLE_COMPACT_MIN_TOKENS: &str = "400000";

/// B273: the permission values a spawn takes: the launcher's "on" / "off" / "" and Claude Code's
/// `--permission-mode` choices.
pub(crate) const KNOWN_PERMISSION_MODES: &[&str] = &[
    "",
    "on",
    "off",
    "acceptEdits",
    "auto",
    "bypassPermissions",
    "default",
    "dontAsk",
    "plan",
];

/// B273: the override values that reach `claude`'s argv from the webview. When `claude` resolves to
/// npm's `claude.cmd`, CreateProcess runs it through cmd.exe, where `&`, `|` or `"` in an argument
/// run a command. A model id or alias is letters, digits and `._-[]:` (`opus`, `opus-4-8[1m]`,
/// `claude-opus-5-5[1m]`); a permission is a known mode; a resumed session id is letters, digits,
/// `-` and `_`. Anything else is refused before the spawn. B476: none may start with `-`: the
/// value goes after a flag, and `claude`'s parser reads it as the next flag (`--resume --add-dir`
/// swallowed the `--settings` that carries the deny rules and the bypass lock).
pub(crate) fn validate_spawn_overrides(overrides: &SessionOverrides) -> Result<(), String> {
    let model_ok = |v: &str| {
        v.len() <= 128
            && !v.starts_with('-')
            && v.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '[' | ']' | ':'))
    };
    for (label, value) in [
        ("model", overrides.model.as_deref()),
        ("fallback model", overrides.fallback_model.as_deref()),
    ] {
        if let Some(v) = value {
            if !model_ok(v.trim()) {
                return Err(format!("invalid {label}: {v:?}"));
            }
        }
    }
    if let Some(p) = overrides.permission.as_deref() {
        if !KNOWN_PERMISSION_MODES.contains(&p) {
            return Err(format!("invalid permission mode: {p:?}"));
        }
    }
    if let Some(u) = overrides.resume_uuid.as_deref() {
        let ok = u.len() <= 128
            && !u.starts_with('-')
            && u.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'));
        if !ok {
            return Err(format!("invalid session id to resume: {u:?}"));
        }
    }
    // B476: a path rides the same command line, through cmd.exe when `claude` is npm's `claude.cmd`.
    if let Some(f) = overrides.system_prompt_file.as_deref() {
        if !crate::spawn_policy::shell_safe(f) {
            return Err(format!("invalid system prompt file: {f:?}"));
        }
    }
    Ok(())
}

/// B83: the model / effort / fallback flags of one launch.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct LaunchFlags {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub fallback_model: Option<String>,
}

/// A flag only for a choice made for THIS launch. s811: a RESUME restores the session's own model
/// (CC docs, sessions.md), so `--model` is passed then only when chosen (a forced model switches the
/// session and drops its cache). B101 (MEASURED on 2.1.295): CC does not restore the effort, so a
/// resume passes back `session_effort` (its newest reply's level) unless one is chosen. The fallback
/// model (T637) is opt-in either way.
pub(crate) fn launch_flags(
    overrides: &SessionOverrides,
    resuming: bool,
    session_effort: Option<&str>,
) -> LaunchFlags {
    let model = if resuming && overrides.model.is_none() {
        None
    } else {
        resolve_cli_model(overrides.model.as_deref(), "")
    };
    let effort = if resuming && overrides.effort.is_none() {
        resolve_cli_effort(session_effort, "", None)
    } else {
        resolve_cli_effort(overrides.effort.as_deref(), "", model.as_deref())
    };
    let fallback_model = resolve_cli_fallback_model(overrides.fallback_model.as_deref(), None);
    LaunchFlags {
        model,
        effort,
        fallback_model,
    }
}

/// B101: the effort a resumed session last answered at, for [`launch_flags`]; read only when used
/// (a resume with no effort chosen). `None` for a new session.
pub(crate) fn resumed_session_effort(
    overrides: &SessionOverrides,
    working_dir: &std::path::Path,
) -> Option<String> {
    if overrides.effort.is_some() {
        return None;
    }
    let uuid = overrides.resume_uuid.as_deref().filter(|s| !s.is_empty())?;
    crate::resume::session_last_effort_blocking(&working_dir.to_string_lossy(), uuid)
}

/// B83: the custom system-prompt file of a launch (T480): absolute as-is, relative against the
/// projects root (T1862). `None` when not asked for or missing: the session gets CC's own prompt
/// instead of a failed spawn, and the log says why.
pub(crate) fn resolve_system_prompt_file(
    input: Option<&str>,
    projects_root: Option<PathBuf>,
) -> Option<PathBuf> {
    let input = input?;
    let candidate = PathBuf::from(input);
    let resolved = if candidate.is_absolute() {
        candidate
    } else {
        match projects_root {
            Some(root) => root.join(&candidate),
            None => {
                log::warn!(
                    "spawn: system_prompt_file is relative ({input}) but the projects root is not set - trying it as given"
                );
                candidate
            }
        }
    };
    if resolved.exists() {
        Some(resolved)
    } else {
        log::warn!(
            "spawn: system_prompt_file does not exist ({}) - skipping the flag",
            resolved.display()
        );
        None
    }
}

/// The cwd a spawn runs in (override, else the agent's working_dir). s702: the T1411 guard checks
/// THE SAME dir through this.
pub(crate) fn resolve_spawn_cwd(
    agent: &AgentConfig,
    overrides: Option<&SessionOverrides>,
) -> std::path::PathBuf {
    match overrides.and_then(|o| o.working_dir_override.as_ref()) {
        Some(path) => std::path::PathBuf::from(path),
        None => {
            let resolved = resolve_working_dir(&agent.working_dir);
            ensure_external_workspace(&agent.working_dir, &resolved);
            resolved
        }
    }
}

/// B25: a project whose folder is gone must not start (CC ran in HOME, its transcript went elsewhere
/// and the pane spun forever). The prefix is a contract (`src/lib/refusal.ts`), like `OCCUPIED:`.
pub(crate) fn check_spawn_dir(cwd: &std::path::Path) -> Result<(), String> {
    if cwd.is_dir() {
        return Ok(());
    }
    Err(format!(
        "MISSING_DIR: this project's folder does not exist: {}",
        cwd.display()
    ))
}

#[cfg(test)]
mod spawn_builder_tests;

#[cfg(test)]
mod background_start_tests {
    use super::{background_start_args, parse_background_job};

    const IN_PLACE: &str = r#"{"worktree":{"bgIsolation":"none"}}"#;

    fn v(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    // B518 (MEASURED on 2.1.326): `--bg` ignores `--session-id`; a resume keeps `--resume <uuid>`.
    #[test]
    fn b518_a_new_session_drops_its_id_and_a_resume_keeps_it() {
        let new = v(&["--session-id", "u-1", "--model", "haiku", "--effort", "low"]);
        assert_eq!(
            background_start_args(&new, false),
            v(&[
                "--model",
                "haiku",
                "--effort",
                "low",
                "--settings",
                IN_PLACE,
                "--bg"
            ])
        );
        let resume = v(&["--resume", "u-1", "--model", "haiku"]);
        assert_eq!(
            background_start_args(&resume, true),
            v(&[
                "--resume",
                "u-1",
                "--model",
                "haiku",
                "--settings",
                IN_PLACE,
                "--bg"
            ])
        );
    }

    // B538: a background session Mizar starts edits in place, its own --settings kept whole.
    #[test]
    fn b538_a_background_start_works_in_place() {
        let with = v(&[
            "--model",
            "haiku",
            "--settings",
            r#"{"statusLine":{"type":"command"},"worktree":{"x":1}}"#,
        ]);
        let out = background_start_args(&with, false);
        assert_eq!(out.iter().filter(|a| *a == "--settings").count(), 1);
        let i = out.iter().position(|a| a == "--settings").unwrap();
        let s: serde_json::Value = serde_json::from_str(&out[i + 1]).unwrap();
        assert_eq!(s["worktree"]["bgIsolation"], "none");
        assert_eq!(s["worktree"]["x"], 1);
        assert_eq!(s["statusLine"]["type"], "command");
        assert_eq!(out.last().map(String::as_str), Some("--bg"));
    }

    // B597: waking a background session passes no flag at all - any flag makes Claude Code copy it.
    #[test]
    fn b597_waking_a_background_session_passes_no_flag() {
        assert_eq!(
            super::background_wake_args("u-1"),
            v(&["--resume", "u-1", "--bg"])
        );
    }

    #[test]
    fn b518_the_job_id_is_read_from_claude_codes_answer() {
        let out = "Starting background service…\nbackgrounded · 12c9758e · b518-probe (idle — send a prompt to start)\n  claude agents             list sessions\n";
        assert_eq!(parse_background_job(out).as_deref(), Some("12c9758e"));
        assert_eq!(parse_background_job("error: folder not trusted"), None);
    }
}

#[cfg(test)]
mod launch_flag_tests {
    use super::*;

    fn with(model: Option<&str>, effort: Option<&str>) -> SessionOverrides {
        SessionOverrides {
            model: model.map(Into::into),
            effort: effort.map(Into::into),
            ..Default::default()
        }
    }

    /// B273: what the UI sends passes; anything that could inject through cmd.exe is refused.
    #[test]
    fn b476_a_value_cannot_become_a_flag_or_a_shell_command() {
        for bad in ["--add-dir", "--allowedTools", "-r"] {
            let resume = SessionOverrides {
                resume_uuid: Some(bad.into()),
                ..Default::default()
            };
            assert!(validate_spawn_overrides(&resume).is_err(), "resume {bad:?}");
            let model = SessionOverrides {
                model: Some(bad.into()),
                ..Default::default()
            };
            assert!(validate_spawn_overrides(&model).is_err(), "model {bad:?}");
            let fallback = SessionOverrides {
                fallback_model: Some(bad.into()),
                ..Default::default()
            };
            assert!(validate_spawn_overrides(&fallback).is_err(), "fallback {bad:?}");
        }
        let id = SessionOverrides {
            resume_uuid: Some("0b7c2e4a-1000-4c1d-9e0a-aaaaaaaaaaaa".into()),
            model: Some("claude-opus-5-5[1m]".into()),
            ..Default::default()
        };
        assert!(validate_spawn_overrides(&id).is_ok());
        let file = |f: &str| SessionOverrides {
            system_prompt_file: Some(f.into()),
            ..Default::default()
        };
        assert!(validate_spawn_overrides(&file("a&calc&.md")).is_err());
        assert!(validate_spawn_overrides(&file("/mock/alpha/prompts/my prompt.md")).is_ok());
        assert!(is_scrubbed_child_env("COORBIT_CDP_PORT"));
        assert!(is_scrubbed_child_env("MIZAR_CDP_PORT"));
        assert!(is_scrubbed_child_env("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"));
    }

    #[test]
    fn b273_spawn_overrides_are_validated() {
        for m in [
            "opus",
            "fable",
            "auto",
            "opus-4-8[1m]",
            "claude-opus-5-5[1m]",
            "claude-haiku-4-5-20251001",
            "",
        ] {
            let o = SessionOverrides {
                model: Some(m.into()),
                fallback_model: Some(m.into()),
                ..Default::default()
            };
            assert!(validate_spawn_overrides(&o).is_ok(), "{m:?}");
        }
        for m in [
            "opus & calc",
            "opus\"",
            "a|b",
            "x^y",
            "a%PATH%",
            "a b",
            "a\nb",
            "$(id)",
        ] {
            let model = SessionOverrides {
                model: Some(m.into()),
                ..Default::default()
            };
            assert!(validate_spawn_overrides(&model).is_err(), "model {m:?}");
            let fallback = SessionOverrides {
                fallback_model: Some(m.into()),
                ..Default::default()
            };
            assert!(validate_spawn_overrides(&fallback).is_err(), "fallback {m:?}");
        }
        for p in KNOWN_PERMISSION_MODES {
            let o = SessionOverrides {
                permission: Some((*p).into()),
                ..Default::default()
            };
            assert!(validate_spawn_overrides(&o).is_ok(), "{p:?}");
        }
        for p in ["plan & calc", "PLAN", "ask"] {
            let o = SessionOverrides {
                permission: Some(p.into()),
                ..Default::default()
            };
            assert!(validate_spawn_overrides(&o).is_err(), "{p:?}");
        }
        let ok = SessionOverrides {
            resume_uuid: Some("bed923cd-d789-4b5e-b2d6-0d4157f5ca9e".into()),
            ..Default::default()
        };
        assert!(validate_spawn_overrides(&ok).is_ok());
        let bad = SessionOverrides {
            resume_uuid: Some("x\" & calc & \"".into()),
            ..Default::default()
        };
        assert!(validate_spawn_overrides(&bad).is_err());
        assert!(validate_spawn_overrides(&SessionOverrides::default()).is_ok());
    }

    // B83: the rule both transports carried inline, pinned once.
    #[test]
    fn a_resume_passes_no_model_or_effort_unless_chosen() {
        let f = launch_flags(&with(None, None), true, None);
        assert_eq!(f.model, None, "a resume restores its own model");
        assert_eq!(
            f.effort, None,
            "no effort read from the session: Claude Code's own default"
        );
    }

    // B101: CC does not restore the effort, so a resume passes back the last level unless one is chosen.
    #[test]
    fn b101_a_resume_restores_the_sessions_own_effort_unless_one_is_chosen() {
        let f = launch_flags(&with(None, None), true, Some("xhigh"));
        assert_eq!(f.effort.as_deref(), Some("xhigh"));
        assert_eq!(f.model, None, "the model still comes back by itself");
        let chosen = launch_flags(&with(None, Some("low")), true, Some("xhigh"));
        assert_eq!(chosen.effort.as_deref(), Some("low"), "the pane's choice wins");
        let fresh = launch_flags(&with(None, None), false, Some("xhigh"));
        assert_eq!(
            fresh.effort,
            resolve_cli_effort(None, "", fresh.model.as_deref()),
            "only a resume"
        );
        let bogus = launch_flags(&with(None, None), true, Some("turbo"));
        assert_eq!(
            bogus.effort, None,
            "a level Claude Code does not accept is not passed"
        );
    }

    #[test]
    fn an_explicit_choice_wins_on_resume_and_on_a_new_session() {
        for resuming in [true, false] {
            let f = launch_flags(&with(Some("opus"), Some("high")), resuming, None);
            assert_eq!(
                f.model,
                resolve_cli_model(Some("opus"), ""),
                "resuming={resuming}"
            );
            assert_eq!(
                f.effort,
                resolve_cli_effort(Some("high"), "", f.model.as_deref()),
                "resuming={resuming}"
            );
        }
    }

    #[test]
    fn a_new_session_with_nothing_chosen_resolves_as_before() {
        let f = launch_flags(&with(None, None), false, None);
        assert_eq!(f.model, resolve_cli_model(None, ""));
        assert_eq!(f.effort, resolve_cli_effort(None, "", f.model.as_deref()));
    }

    #[test]
    fn system_prompt_file_absolute_relative_and_missing() {
        let dir = std::env::temp_dir().join(format!("lc-sp-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("prompts")).unwrap();
        let file = dir.join("prompts").join("lean.md");
        std::fs::write(&file, "x").unwrap();
        assert_eq!(
            resolve_system_prompt_file(file.to_str(), None),
            Some(file.clone())
        );
        assert_eq!(
            resolve_system_prompt_file(Some("prompts/lean.md"), Some(dir.clone())),
            Some(dir.join("prompts/lean.md"))
        );
        assert_eq!(
            resolve_system_prompt_file(Some("prompts/gone.md"), Some(dir.clone())),
            None
        );
        assert_eq!(resolve_system_prompt_file(None, Some(dir.clone())), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
