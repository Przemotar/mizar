//! An external lane's workspace: a folder outside the repo (a working dir starting with `..`),
//! created with a README on its first launch. Moved out of lib.rs (B751, the ratchet).

/// Seed for an auto-created external workspace (e.g. the `bare` lane), so the folder documents
/// itself. A README: Claude Code auto-loads only `CLAUDE.md`, so the session stays vanilla.
const EXTERNAL_WORKSPACE_README: &str = "\
# Bare — vanilla Claude Code lane (harness baseline)

Auto-created by claude-launcher. This folder lives OUTSIDE the git repo on purpose: a session
launched here inherits NO project `.claude/skills` and no `.git` (claude-code discovers project
skills by walking UP from the cwd to the repo root — there is no repo above this folder).

Keep this folder free of any `CLAUDE.md` — that's the whole point. The launcher still applies the
default `claudemd-only` custom system prompt; claude-code's own base prompt + tools always remain.

Use for: harness baseline/control (same prompt here vs a fully-harnessed agent) and raw-ish prompts.
";
pub(crate) fn ensure_external_workspace(configured: &str, resolved: &std::path::Path) {
    let escapes_repo =
        std::path::Path::new(configured).components().next() == Some(std::path::Component::ParentDir);
    if !escapes_repo || resolved.exists() {
        return;
    }
    if let Err(e) = std::fs::create_dir_all(resolved) {
        log::warn!("ensure_external_workspace: create_dir_all({resolved:?}) failed: {e}");
        return;
    }
    let readme = resolved.join("README.md");
    if !readme.exists() {
        if let Err(e) = std::fs::write(&readme, EXTERNAL_WORKSPACE_README) {
            log::warn!("ensure_external_workspace: seeding README at {readme:?} failed: {e}");
        }
    }
    log::info!("ensure_external_workspace: created external workspace {resolved:?}");
}
