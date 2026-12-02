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
mod spawn_builder_tests {
    //! T1753: these pin the claude argv / env exactly (a dropped `--resume` or a leaked `-p` was
    //! once visible only at runtime); no `pty_host` may move a byte of it.
    use super::{
        build_claude_spawn, default_pty_host, effective_pty_host, is_append_mode, parse_pty_host,
        parse_pty_host_on, system_prompt_flag, trust_confirm_window, PtyHost, SpawnInputs, IDLE_COMPACT_ENV,
        SESSION_HOST_UNAVAILABLE, TMUX_HOST_UNAVAILABLE, TRUST_OBSERVE_WINDOW,
    };
    use std::path::PathBuf;

    /// B344: a non-UTF-8 entry (a name or a value) is left out; the rest of the snapshot stands.
    #[test]
    fn a_non_utf8_env_entry_is_skipped_not_panicked_on() {
        use std::ffi::OsString;
        #[cfg(unix)]
        let bad = || {
            use std::os::unix::ffi::OsStringExt;
            OsString::from_vec(vec![b'x', 0xff, 0xfe])
        };
        #[cfg(windows)]
        let bad = || {
            use std::os::windows::ffi::OsStringExt;
            // An unpaired surrogate: valid UTF-16 to the OS, not valid UTF-8.
            OsString::from_wide(&[0x78, 0xD800])
        };
        let vars = vec![
            (OsString::from("PATH"), OsString::from("/usr/bin")),
            (OsString::from("BAD_VALUE"), bad()),
            (bad(), OsString::from("value")),
            (OsString::from("HOME"), OsString::from("/mock/home")),
        ];
        assert_eq!(
            super::utf8_env_snapshot(vars),
            vec![
                ("PATH".to_string(), "/usr/bin".to_string()),
                ("HOME".to_string(), "/mock/home".to_string()),
            ]
        );
    }

    fn base() -> SpawnInputs {
        SpawnInputs {
            claude_path: PathBuf::from("/usr/local/bin/claude"),
            resuming: false,
            session_uuid: "abc-123".into(),
            permission: "on".into(),
            cli_model: None,
            cli_effort: None,
            cli_fallback_model: None,
            system_prompt_file: None,
            system_prompt_append: false,
            working_dir: PathBuf::from("/repo/project"),
            parent_env: Vec::new(),
            path_override: None,
            shim_exe: None,
            attach_job: None,
            remote_control: None,
            protected_files: Default::default(),
            lock_bypass: false,
            mod_dir: None,
            resume_hint: None,
            drops_dir: None,
            setting_sources: None,
        }
    }

    // B49 (MEASURED on 2.1.287): a background session's resume is `claude attach <job>` and nothing
    // else; `--resume` exits 1, `attach` opens it and a bracketed paste + CR submits into it.
    #[test]
    fn b49_a_background_session_is_attached_not_resumed() {
        let plan = build_claude_spawn(&SpawnInputs {
            resuming: true,
            cli_model: Some("opus".into()),
            shim_exe: Some("/x/launcher".into()),
            attach_job: Some("977dd82a".into()),
            remote_control: Some("alpha".into()),
            ..base()
        });
        assert_eq!(plan.args, ["attach", "977dd82a"]);
        assert!(plan.env.iter().any(|(k, _)| k == "CLAUDE_LAUNCHER_SESSION"));
    }

    #[test]
    fn b186_idle_compaction_starts_at_400k_unless_he_set_it() {
        let plan = build_claude_spawn(&base());
        assert!(plan
            .env
            .iter()
            .any(|(k, v)| k == IDLE_COMPACT_ENV && v == "400000"));
        let own = build_claude_spawn(&SpawnInputs {
            parent_env: vec![(IDLE_COMPACT_ENV.into(), "300000".into())],
            ..base()
        });
        let values: Vec<&str> = own
            .env
            .iter()
            .filter(|(k, _)| k == IDLE_COMPACT_ENV)
            .map(|(_, v)| v.as_str())
            .collect();
        assert_eq!(values, ["300000"], "his own value stays, once");
    }

    #[test]
    fn b104_remote_control_is_named_on_fresh_and_resumed_spawns() {
        let fresh = build_claude_spawn(&SpawnInputs {
            remote_control: Some("alpha".into()),
            ..base()
        });
        assert_eq!(
            fresh.args,
            [
                "--session-id",
                "abc-123",
                "--dangerously-skip-permissions",
                "--remote-control",
                "alpha"
            ]
        );
        let resumed = build_claude_spawn(&SpawnInputs {
            resuming: true,
            remote_control: Some("alpha".into()),
            ..base()
        });
        assert_eq!(&resumed.args[..2], ["--resume", "abc-123"]);
        assert!(resumed
            .args
            .windows(2)
            .any(|w| w == ["--remote-control", "alpha"]));
        // off, or an empty name: no flag (the optional value would swallow the next token)
        for rc in [None, Some(String::new()), Some("  ".into())] {
            let plan = build_claude_spawn(&SpawnInputs {
                remote_control: rc,
                ..base()
            });
            assert!(!plan.args.iter().any(|x| x == "--remote-control"));
        }
    }

    #[test]
    fn fresh_session_argv() {
        let plan = build_claude_spawn(&base());
        assert_eq!(plan.program, PathBuf::from("/usr/local/bin/claude"));
        assert_eq!(
            plan.args,
            ["--session-id", "abc-123", "--dangerously-skip-permissions"]
        );
        assert_eq!(plan.cwd, "/repo/project");
    }

    // s842 obs 23 (MEASURED with the raw tap): a direct-host boot had ZERO SGR colour sequences, a
    // tmux one 132 - only the tmux path declared a TERM. The plan owns it for every host.
    #[test]
    fn the_plan_declares_the_terminal_the_launcher_actually_is() {
        let plan = build_claude_spawn(&base());
        let term: Vec<&String> = plan
            .env
            .iter()
            .filter(|(k, _)| k == "TERM")
            .map(|(_, v)| v)
            .collect();
        assert_eq!(term, vec![&crate::tmux_host::PANE_TERM.to_string()]);
    }

    #[test]
    fn an_inherited_terminal_type_does_not_win_over_ours() {
        // From a `TERM=dumb` shell that reached Claude Code; ours must come last (env applied in order).
        let plan = build_claude_spawn(&SpawnInputs {
            parent_env: vec![("TERM".into(), "dumb".into())],
            ..base()
        });
        let last_term = plan
            .env
            .iter()
            .rfind(|(k, _)| k == "TERM")
            .map(|(_, v)| v.clone());
        assert_eq!(last_term.as_deref(), Some(crate::tmux_host::PANE_TERM));
    }

    #[test]
    fn resume_session_argv() {
        let plan = build_claude_spawn(&SpawnInputs {
            resuming: true,
            ..base()
        });
        assert_eq!(
            plan.args,
            ["--resume", "abc-123", "--dangerously-skip-permissions"]
        );
    }

    #[test]
    fn permission_modes_reach_the_argv() {
        let off = build_claude_spawn(&SpawnInputs {
            permission: "off".into(),
            ..base()
        });
        assert_eq!(off.args, ["--session-id", "abc-123"]);
        let plan_mode = build_claude_spawn(&SpawnInputs {
            permission: "plan".into(),
            ..base()
        });
        assert_eq!(
            plan_mode.args,
            ["--session-id", "abc-123", "--permission-mode", "plan"]
        );
    }

    #[test]
    fn every_optional_flag_in_its_current_order() {
        // The ORDER is the contract: identity → permission → model → effort → fallback → system
        // prompt; a diff of this vector proves a refactor changed nothing.
        let plan = build_claude_spawn(&SpawnInputs {
            resuming: true,
            cli_model: Some("opus".into()),
            cli_effort: Some("high".into()),
            cli_fallback_model: Some("sonnet".into()),
            system_prompt_file: Some("/repo/prompt.md".into()),
            ..base()
        });
        assert_eq!(
            plan.args,
            [
                "--resume",
                "abc-123",
                "--dangerously-skip-permissions",
                "--model",
                "opus",
                "--effort",
                "high",
                "--fallback-model",
                "sonnet",
                "--system-prompt-file",
                "/repo/prompt.md",
            ]
        );
    }

    #[test]
    fn interactive_spawn_never_carries_p() {
        // Fence ①: the PTY transport must stay off `-p`. Every optional input switched on.
        let plan = build_claude_spawn(&SpawnInputs {
            resuming: true,
            cli_model: Some("opus".into()),
            cli_effort: Some("high".into()),
            cli_fallback_model: Some("sonnet".into()),
            system_prompt_file: Some("/repo/prompt.md".into()),
            ..base()
        });
        for forbidden in ["-p", "--print", "--input-format", "--output-format"] {
            assert!(
                !plan.args.iter().any(|a| a == forbidden),
                "{forbidden} leaked into the interactive argv: {:?}",
                plan.args
            );
        }
    }

    #[test]
    fn missing_system_prompt_is_the_callers_call() {
        // The builder never touches the filesystem: `None` = the caller already found the file
        // missing and logged it, so no flag is emitted.
        let plan = build_claude_spawn(&SpawnInputs {
            system_prompt_file: None,
            ..base()
        });
        assert!(!plan.args.iter().any(|a| a == "--system-prompt-file"));
    }

    // T1902: Append adds the file to CC's own prompt instead of replacing it; one flag per mode.
    #[test]
    fn append_mode_spawns_with_the_append_flag_only() {
        let plan = build_claude_spawn(&SpawnInputs {
            system_prompt_file: Some("/repo/design-session.md".into()),
            system_prompt_append: true,
            ..base()
        });
        assert_eq!(
            &plan.args[plan.args.len() - 2..],
            ["--append-system-prompt-file", "/repo/design-session.md"]
        );
        assert!(!plan.args.iter().any(|a| a == "--system-prompt-file"));
    }

    #[test]
    fn replace_mode_is_unchanged_and_never_carries_the_append_flag() {
        let plan = build_claude_spawn(&SpawnInputs {
            system_prompt_file: Some("/repo/prompt.md".into()),
            ..base()
        });
        assert_eq!(
            &plan.args[plan.args.len() - 2..],
            ["--system-prompt-file", "/repo/prompt.md"]
        );
        assert!(!plan.args.iter().any(|a| a == "--append-system-prompt-file"));
    }

    #[test]
    fn a_missing_file_in_append_mode_emits_no_prompt_flag() {
        let plan = build_claude_spawn(&SpawnInputs {
            system_prompt_file: None,
            system_prompt_append: true,
            ..base()
        });
        assert!(!plan
            .args
            .iter()
            .any(|a| a == "--system-prompt-file" || a == "--append-system-prompt-file"));
    }

    #[test]
    fn only_an_explicit_append_mode_appends() {
        // A saved config from before T1902 carries no mode: it stays Replace.
        assert!(!is_append_mode(None));
        assert!(!is_append_mode(Some("replace")));
        assert!(!is_append_mode(Some("")));
        assert!(!is_append_mode(Some("APPEND ")));
        assert!(is_append_mode(Some("append")));
        assert_eq!(system_prompt_flag(false), "--system-prompt-file");
        assert_eq!(system_prompt_flag(true), "--append-system-prompt-file");
    }

    #[test]
    fn cc_nesting_env_is_removed_and_filtered() {
        // T1415: env_remove unsets what portable-pty inherits; the filter stops the forwarding loop
        // re-adding the scrubbed keys.
        let plan = build_claude_spawn(&SpawnInputs {
            parent_env: vec![
                ("CLAUDECODE".into(), "1".into()),
                ("CLAUDE_CODE_SESSION_ID".into(), "parent".into()),
                ("ANTHROPIC_API_KEY".into(), "k".into()),
                ("HOME".into(), "/fakehome".into()),
            ],
            ..base()
        });
        assert!(plan.env_remove.contains(&"CLAUDECODE".to_string()));
        assert!(plan.env_remove.contains(&"CLAUDE_CODE_SESSION_ID".to_string()));
        assert_eq!(plan.env_remove.len(), 10); // B590: + MIZAR_CDP_PORT
        assert!(!plan.env.iter().any(|(k, _)| k == "CLAUDECODE"));
        assert!(!plan.env.iter().any(|(k, _)| k == "CLAUDE_CODE_SESSION_ID"));
        assert!(plan.env.contains(&("ANTHROPIC_API_KEY".into(), "k".into())));
        assert!(plan.env.contains(&("HOME".into(), "/fakehome".into())));
    }

    #[test]
    fn b418_the_launchers_own_switches_never_reach_the_child() {
        // B418 (7): the arming switch LC_AUDIT_DRIVER is removed from what portable-pty inherits
        // and never forwarded by the copy loop. LC_HOOK_PORT stays (review: tools inside a session
        // may find the server through it; a port is no secret), as does an unrelated LC_ name.
        let plan = build_claude_spawn(&SpawnInputs {
            parent_env: vec![
                ("LC_AUDIT_DRIVER".into(), "1".into()),
                ("LC_HOOK_PORT".into(), "47123".into()),
                ("LC_ALL".into(), "C.UTF-8".into()),
            ],
            ..base()
        });
        assert!(plan.env_remove.contains(&"LC_AUDIT_DRIVER".to_string()));
        assert!(!plan.env.iter().any(|(key, _)| key == "LC_AUDIT_DRIVER"));
        for k in ["LC_HOOK_PORT", "LC_ALL"] {
            assert!(!plan.env_remove.contains(&k.to_string()), "{k} must stay");
            assert!(plan.env.iter().any(|(key, _)| key == k), "{k} must be forwarded");
        }
    }

    // T1773: a resume is `--resume <uuid>` and nothing that could carry a prompt or press Enter
    // (MEASURED: no resume-time auto-write; "Continue from where you left off" is a literal inside
    // `claude` 2.1.278).
    #[test]
    fn a_resume_writes_nothing_into_the_session() {
        let plan = build_claude_spawn(&SpawnInputs {
            resuming: true,
            session_uuid: "2b9f1c60-0000-4000-8000-000000000001".into(),
            ..base()
        });
        let i = plan
            .args
            .iter()
            .position(|a| a == "--resume")
            .expect("--resume present");
        assert_eq!(plan.args[i + 1], "2b9f1c60-0000-4000-8000-000000000001");
        // Nothing that makes Claude Code answer: no one-shot prompt, no prompt file, no text.
        for flag in ["-p", "--print", "--prompt", "--append-system-prompt"] {
            assert!(!plan.args.iter().any(|a| a == flag), "resume argv carries {flag}");
        }
        assert!(!plan.args.iter().any(|a| a.contains("Continue from where")));
        assert!(!plan.args.iter().any(|a| a.contains('\r')));
    }

    // T1775: every interactive spawn carries the statusline shim; dropping it puts the bar back on the
    // endpoint, silently.
    #[test]
    fn the_spawn_points_claude_codes_statusline_at_the_shim() {
        let plan = build_claude_spawn(&SpawnInputs {
            shim_exe: Some("/opt/launcher".into()),
            ..base()
        });
        let i = plan
            .args
            .iter()
            .position(|a| a == "--settings")
            .expect("--settings present");
        let json = &plan.args[i + 1];
        let v: serde_json::Value = serde_json::from_str(json).expect("valid JSON");
        assert_eq!(v["statusLine"]["type"], "command");
        assert_eq!(
            v["statusLine"]["command"],
            format!(
                "{} --statusline-shim abc-123",
                crate::statusline_shim::quote_shim_exe("/opt/launcher")
            )
        );
        // Without a known exe the flag is absent rather than broken.
        assert!(!build_claude_spawn(&base()).args.iter().any(|a| a == "--settings"));
    }

    // B419 (4) + review 2/3: a spawned session is denied the whole config folder (tokens, the
    // setting, the mode ledger), in the same per-spawn settings object as the statusline shim; an
    // outside spawn while the setting is off also gets the bypass lock.
    #[test]
    fn b419_every_spawn_denies_the_config_folder() {
        let files = crate::spawn_policy::protected_files_in(&[std::path::Path::new("/opt/cfg")]);
        let settings_of = |plan: &super::SpawnPlan| -> serde_json::Value {
            let i = plan
                .args
                .iter()
                .position(|a| a == "--settings")
                .expect("--settings present");
            assert_eq!(plan.args.iter().filter(|a| *a == "--settings").count(), 1);
            serde_json::from_str(&plan.args[i + 1]).expect("valid JSON")
        };
        let plan = build_claude_spawn(&SpawnInputs {
            shim_exe: Some("/opt/launcher".into()),
            protected_files: files.clone(),
            ..base()
        });
        let v = settings_of(&plan);
        assert_eq!(v["statusLine"]["type"], "command");
        assert_eq!(v["permissions"]["deny"][0], "Read(//opt/cfg)");
        assert_eq!(v["permissions"]["deny"][3], "Edit(//opt/cfg/**)");
        assert_eq!(v["sandbox"]["filesystem"]["denyRead"][0], "/opt/cfg");
        assert!(v["permissions"].get("disableBypassPermissionsMode").is_none());
        let locked = build_claude_spawn(&SpawnInputs {
            permission: String::new(),
            protected_files: files,
            lock_bypass: true,
            ..base()
        });
        let v = settings_of(&locked);
        assert_eq!(v["permissions"]["disableBypassPermissionsMode"], "disable");
    }

    #[test]
    fn b789_the_qa_runner_isolates_the_twin_only() {
        assert_eq!(
            super::qa_setting_sources(false, Some("project,local")).as_deref(),
            Some("project,local")
        );
        assert_eq!(
            super::qa_setting_sources(true, Some("project,local")),
            None,
            "never the shipped Mizar"
        );
        assert_eq!(super::qa_setting_sources(false, Some("project,--settings")), None);
        assert_eq!(super::qa_setting_sources(false, None), None);
        let plan = build_claude_spawn(&SpawnInputs {
            setting_sources: Some("project,local".into()),
            ..base()
        });
        let at = plan
            .args
            .iter()
            .position(|a| a == "--setting-sources")
            .expect("flag");
        assert_eq!(plan.args[at + 1], "project,local");
        let bg = super::background_start_args(&plan.args, false);
        assert!(
            bg.windows(2)
                .any(|w| w[0] == "--setting-sources" && w[1] == "project,local"),
            "kept in the background start"
        );
    }

    #[test]
    fn b780_dropped_copies_are_readable_by_a_rule_not_an_added_dir() {
        let dir = if cfg!(windows) {
            "C:\\state\\drops"
        } else {
            "/state/drops"
        };
        let plan = build_claude_spawn(&SpawnInputs {
            drops_dir: Some(dir.into()),
            ..base()
        });
        assert!(
            !plan.args.iter().any(|a| a == "--add-dir"),
            "no --add-dir (it asks at every start)"
        );
        let at = plan
            .args
            .iter()
            .position(|a| a == "--settings")
            .expect("--settings");
        let v: serde_json::Value = serde_json::from_str(&plan.args[at + 1]).unwrap();
        let rule = format!("Read({}/**)", crate::spawn_policy::rule_path(dir));
        assert_eq!(v["permissions"]["allow"], serde_json::json!([rule]));
    }

    #[test]
    fn b618_a_new_session_loads_mizars_mod_and_its_background_start_keeps_it() {
        let plan = build_claude_spawn(&SpawnInputs {
            mod_dir: Some("/mock/state/mod".into()),
            ..base()
        });
        let at = plan
            .args
            .iter()
            .position(|a| a == "--plugin-dir")
            .expect("--plugin-dir");
        assert_eq!(plan.args[at + 1], "/mock/state/mod");
        let bg = crate::sessions::spawn_plan::background_start_args(&plan.args, false);
        let at = bg.iter().position(|a| a == "--plugin-dir").expect("kept by --bg");
        assert_eq!(bg[at + 1], "/mock/state/mod");
        // no mod: no flag; an attach takes the id only (the background session keeps its own flags)
        assert!(!build_claude_spawn(&base())
            .args
            .iter()
            .any(|a| a == "--plugin-dir"));
        let attach = build_claude_spawn(&SpawnInputs {
            mod_dir: Some("/mock/state/mod".into()),
            attach_job: Some("job1".into()),
            ..base()
        });
        assert_eq!(attach.args, vec!["attach".to_string(), "job1".to_string()]);
    }

    #[test]
    fn path_override_wins_over_the_inherited_path() {
        // The enriched PATH comes AFTER the forwarded one (s703: a Finder .app has no node / claude
        // on PATH).
        let plan = build_claude_spawn(&SpawnInputs {
            parent_env: vec![("PATH".into(), "/usr/bin".into())],
            path_override: Some("/opt/homebrew/bin:/usr/bin".into()),
            ..base()
        });
        let last_path = plan.env.iter().rfind(|(k, _)| k == "PATH").expect("PATH present");
        assert_eq!(last_path.1, "/opt/homebrew/bin:/usr/bin");
    }

    #[test]
    fn launcher_marker_is_always_set() {
        let plan = build_claude_spawn(&base());
        assert_eq!(
            plan.env.last(),
            Some(&("CLAUDE_LAUNCHER_SESSION".to_string(), "1".to_string()))
        );
    }

    /// s842 point 1: the tmux host boots measurably slower (cold server, pane, `claude`: the dialog
    /// came 5.0 s after the attach client's first bytes, past the direct host's 8 s under load).
    #[test]
    fn the_trust_confirm_window_is_wider_on_the_slower_host() {
        assert_eq!(trust_confirm_window(PtyHost::Direct).as_secs(), 8);
        assert!(trust_confirm_window(PtyHost::Tmux) > trust_confirm_window(PtyHost::Direct));
        // The observe window must outlast BOTH, or the expiry warning can never be written and the
        // miss goes silent again — which is the defect, not the clock.
        assert!(TRUST_OBSERVE_WINDOW > trust_confirm_window(PtyHost::Tmux));
        assert!(TRUST_OBSERVE_WINDOW > trust_confirm_window(PtyHost::Host));
    }

    #[test]
    fn pty_host_parses_and_defaults_to_the_session_host_on_windows() {
        for windows in [false, true] {
            assert_eq!(parse_pty_host_on(Some("tmux"), windows), PtyHost::Tmux);
            assert_eq!(parse_pty_host_on(Some(" tmux "), windows), PtyHost::Tmux);
            assert_eq!(parse_pty_host_on(Some("host"), windows), PtyHost::Host);
            // `direct` stays selectable on both.
            assert_eq!(parse_pty_host_on(Some("direct"), windows), PtyHost::Direct);
        }
        // T1819: absent / empty / unknown = the platform default (Windows: the host; else direct).
        for raw in [None, Some(""), Some("TMUX"), Some("HOST")] {
            assert_eq!(parse_pty_host_on(raw, true), PtyHost::Host, "{raw:?} on Windows");
            assert_eq!(
                parse_pty_host_on(raw, false),
                PtyHost::Direct,
                "{raw:?} off Windows"
            );
        }
        // `parse_pty_host` is the same function on this build's platform.
        assert_eq!(parse_pty_host(None), default_pty_host(cfg!(windows)));
    }

    #[test]
    fn t1819_a_defaulted_config_gets_the_host_where_it_can_run_and_direct_where_it_cannot() {
        use super::pty_host_status_of;
        let win_default = parse_pty_host_on(None, true);
        // Host available: detached, so the "sessions end with the launcher" banner does not show.
        let s = pty_host_status_of(win_default, false, true, false);
        assert!(s.detached && !s.degraded);
        // Host not available (no exe beside the launcher, a job that forbids breakaway): direct,
        // with the log line; the spawn never fails.
        assert_eq!(
            effective_pty_host(win_default, false, false),
            (PtyHost::Direct, Some(SESSION_HOST_UNAVAILABLE))
        );
        // Off Windows the default is direct and silent whatever is installed (tmux stays opt-in).
        for (tmux, host) in [(false, false), (true, true)] {
            assert_eq!(
                effective_pty_host(parse_pty_host_on(None, false), tmux, host),
                (PtyHost::Direct, None)
            );
        }
    }

    #[test]
    fn t1819_the_session_host_is_used_only_when_configured_and_available() {
        // An explicit `direct` keeps the host out of the spawn, whatever this machine could do.
        for (tmux, host) in [(false, false), (true, true), (false, true)] {
            assert_eq!(
                effective_pty_host(parse_pty_host(Some("direct")), tmux, host),
                (PtyHost::Direct, None)
            );
        }
        assert_eq!(
            effective_pty_host(PtyHost::Host, false, true),
            (PtyHost::Host, None)
        );
        // Asked for and not available (macOS, no binary, a job that forbids breakaway): direct, loudly.
        assert_eq!(
            effective_pty_host(PtyHost::Host, true, false),
            (PtyHost::Direct, Some(SESSION_HOST_UNAVAILABLE))
        );
        // tmux availability is not the session host's.
        assert_eq!(
            effective_pty_host(PtyHost::Tmux, false, true),
            (PtyHost::Direct, Some(TMUX_HOST_UNAVAILABLE))
        );
    }

    #[test]
    fn t1819_a_resume_of_a_hosted_session_attaches_whatever_the_key_says() {
        use super::host_for_spawn;
        // The rollback (key removed) with a session still running in its host: attach, never a
        // second claude beside it.
        assert_eq!(host_for_spawn(PtyHost::Direct, true), PtyHost::Host);
        assert_eq!(host_for_spawn(PtyHost::Tmux, true), PtyHost::Host);
        // No live host for the uuid: the configured host, untouched (the no-op guarantee).
        for h in [PtyHost::Direct, PtyHost::Tmux, PtyHost::Host] {
            assert_eq!(host_for_spawn(h, false), h);
        }
    }

    #[test]
    fn t1819_the_banner_hides_on_the_session_host_and_stays_after_a_fallback() {
        use super::pty_host_status_of;
        let s = pty_host_status_of(PtyHost::Host, false, true, false);
        assert!(s.detached && !s.degraded, "host in effect: no banner");
        let s = pty_host_status_of(PtyHost::Host, false, true, true);
        assert!(
            !s.detached && s.degraded,
            "a spawn fell back to direct: the banner stays on"
        );
        let s = pty_host_status_of(PtyHost::Host, false, false, false);
        assert!(!s.detached && s.degraded, "asked for, not available");
        // A direct host is untouched by a fallback flag it never set.
        let s = pty_host_status_of(PtyHost::Direct, false, true, true);
        assert!(!s.detached && !s.degraded);
    }

    #[test]
    fn tmux_host_falls_back_to_direct_with_a_log_line() {
        // No tmux binary at spawn time → direct, loudly. Both `direct` cases stay silent.
        assert_eq!(
            effective_pty_host(PtyHost::Direct, false, false),
            (PtyHost::Direct, None)
        );
        assert_eq!(
            effective_pty_host(PtyHost::Direct, true, true),
            (PtyHost::Direct, None)
        );
        assert_eq!(
            effective_pty_host(PtyHost::Tmux, false, true),
            (PtyHost::Direct, Some(TMUX_HOST_UNAVAILABLE))
        );
        assert_eq!(
            TMUX_HOST_UNAVAILABLE,
            "pty_host=tmux requested but tmux host not available; using direct"
        );
    }

    #[test]
    fn pty_host_status_reports_detached_only_when_tmux_is_in_effect() {
        use super::pty_host_status_of;
        // Direct (explicit, or the default off Windows; the T1818 banner case): not degraded.
        let s = pty_host_status_of(PtyHost::Direct, false, false, false);
        assert!(!s.detached && !s.degraded);
        // tmux asked for, tmux missing: direct AND degraded.
        let s = pty_host_status_of(PtyHost::Tmux, false, false, false);
        assert!(!s.detached && s.degraded);
        let s = pty_host_status_of(PtyHost::Tmux, true, false, false);
        assert!(s.detached && !s.degraded);
    }

    #[test]
    fn t1818_banner_offers_the_host_only_where_it_can_run() {
        use super::pty_host_status_of;
        assert!(pty_host_status_of(PtyHost::Direct, false, true, false).host_available);
        assert!(!pty_host_status_of(PtyHost::Direct, false, false, false).host_available);
    }

    #[test]
    fn t1818_enable_host_sets_the_key_and_keeps_every_other_line() {
        use super::with_pty_host_host;
        // No key yet: added as the first line; the agents list and its comment survive verbatim.
        let body = "# my launcher\nagents:\n  - id: a\n    label: A\n";
        assert_eq!(
            with_pty_host_host(body),
            "pty_host: host\n# my launcher\nagents:\n  - id: a\n    label: A\n"
        );
        // An existing top-level value is replaced, not duplicated; CRLF files stay CRLF.
        let crlf = "pty_host: direct\r\nagents: []\r\n";
        assert_eq!(with_pty_host_host(crlf), "pty_host: host\r\nagents: []\r\n");
        // An INDENTED `pty_host:` belongs to something else and is left alone.
        let nested = "agents:\n  - id: a\n    pty_host: direct\n";
        assert_eq!(
            with_pty_host_host(nested),
            "pty_host: host\nagents:\n  - id: a\n    pty_host: direct\n"
        );
        // An empty / missing file becomes just the key.
        assert_eq!(with_pty_host_host(""), "pty_host: host\n");
        // The written text parses to the host the spawn will use.
        let parsed: serde_yaml::Value = serde_yaml::from_str(&with_pty_host_host(body)).unwrap();
        assert_eq!(parse_pty_host(parsed["pty_host"].as_str()), PtyHost::Host);
    }

    #[test]
    fn tmux_host_is_used_only_when_configured_and_available() {
        // The flag is the ONLY way in: an installed tmux changes nothing on the default host.
        for windows in [false, true] {
            assert_ne!(
                effective_pty_host(parse_pty_host_on(None, windows), true, true).0,
                PtyHost::Tmux
            );
        }
        assert_eq!(
            effective_pty_host(parse_pty_host(Some("tmux")), true, true),
            (PtyHost::Tmux, None)
        );
    }

    #[test]
    fn the_flag_cannot_change_the_argv() {
        // `pty_host` is not an input of the builder: the tmux host wraps this same plan.
        let plan = build_claude_spawn(&base());
        for available in [false, true] {
            let (_host, _note) = effective_pty_host(parse_pty_host(Some("tmux")), available, available);
            assert_eq!(plan, build_claude_spawn(&base()));
        }
        assert_eq!(
            plan.args,
            ["--session-id", "abc-123", "--dangerously-skip-permissions"]
        );
    }
}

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
