//! B623 (2.1.323): "a program that starts Claude Code can set `CLAUDE_CODE_RESUME_HINT_COMMAND` to
//! have the exit hint name its own resume command". MEASURED on 2.1.332 (its bundle and a ConPTY probe,
//! 2026-11-26): the value counts only when it is one program name (`/^\w[\w-]*$/`: no path, no space)
//! and the hint then reads `Resume this session with: mizar --resume <id>`; anything else leaves
//! Claude Code's own `claude --resume <id>`. Mizar takes `--resume <id>` (`control.rs`) and shows that
//! session in a pane.

/// The variable Claude Code reads.
pub(crate) const RESUME_HINT_ENV: &str = "CLAUDE_CODE_RESUME_HINT_COMMAND";
/// The command the hint names.
pub(crate) const RESUME_HINT_PROGRAM: &str = "mizar";

/// The program for the hint, when `mizar` is a command on this machine's PATH - a hint must never name
/// something that does not run. `on_path` is injected (the tests; `which` in the app).
pub(crate) fn resume_hint_command(on_path: impl Fn(&str) -> bool) -> Option<String> {
    on_path(RESUME_HINT_PROGRAM).then(|| RESUME_HINT_PROGRAM.to_string())
}

/// The hint on this machine: `mizar` on this process's PATH, or O0067's switch went on since it started
/// (this process still has the old PATH; a new terminal has the new one).
pub(crate) fn resume_hint_here() -> Option<String> {
    resume_hint_command(|p| crate::path::on_path_cached(p) || crate::path_command::is_on())
}

/// The pane's env gets the hint; a value he set himself (the launcher's own env) wins.
pub(crate) fn push_resume_hint(
    hint: Option<&str>,
    parent_env: &[(String, String)],
    env: &mut Vec<(String, String)>,
) {
    if let Some(cmd) = hint {
        if !parent_env.iter().any(|(k, _)| k == RESUME_HINT_ENV) {
            env.push((RESUME_HINT_ENV.into(), cmd.to_string()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hint_in(env: &[(String, String)]) -> Vec<String> {
        env.iter()
            .filter(|(k, _)| k == RESUME_HINT_ENV)
            .map(|(_, v)| v.clone())
            .collect()
    }

    // B623: the pane's env names Mizar in Claude Code's exit hint - only when the command runs here,
    // and never over a value he set himself
    #[test]
    fn b623_the_exit_hint_names_mizar_when_it_runs() {
        let mut env = Vec::new();
        push_resume_hint(resume_hint_command(|p| p == "mizar").as_deref(), &[], &mut env);
        assert_eq!(hint_in(&env), vec!["mizar".to_string()]);

        let mut env = Vec::new();
        push_resume_hint(resume_hint_command(|_| false).as_deref(), &[], &mut env);
        assert!(hint_in(&env).is_empty());

        let mut env = Vec::new();
        let his = vec![(RESUME_HINT_ENV.to_string(), "mine".to_string())];
        push_resume_hint(Some("mizar"), &his, &mut env);
        assert!(hint_in(&env).is_empty());
    }
}
