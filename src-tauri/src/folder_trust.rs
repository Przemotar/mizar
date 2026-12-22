//! B900: has the user answered Claude Code's "do you trust this folder?" for a project? Read from
//! Claude Code's own record, before Mizar runs something that lets the folder's files start a program
//! (`git worktree add` with its hooks, `claude mcp list` with its servers). No answer = not trusted.

use std::path::{Path, PathBuf};

/// Claude Code's state file: beside `~/.claude`, or inside `CLAUDE_CONFIG_DIR` when that is set.
fn state_file() -> Option<PathBuf> {
    match std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()) {
        Some(dir) => Some(PathBuf::from(dir).join(".claude.json")),
        None => crate::model::user_home().map(|h| h.join(".claude.json")),
    }
}

fn key(path: &str, windows: bool) -> String {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let path = if windows {
        path.replace('\\', "/").to_lowercase()
    } else {
        path.to_string()
    };
    path.trim_end_matches('/').to_string()
}

/// Pure: `dir` or a folder above it was accepted, as Claude Code itself asks it.
fn trusted_in(state: &serde_json::Value, dir: &str, windows: bool) -> bool {
    let Some(projects) = state.get("projects").and_then(|p| p.as_object()) else {
        return false;
    };
    let dir = key(dir, windows);
    projects.iter().any(|(at, project)| {
        let at = key(at, windows);
        project.get("hasTrustDialogAccepted").and_then(|t| t.as_bool()) == Some(true)
            && (dir == at || dir.strip_prefix(&at).is_some_and(|rest| rest.starts_with('/')))
    })
}

/// The home folder counts too: Claude Code keeps its answer there for one session only, and what
/// lies in it is the user's own.
pub(crate) fn is_trusted(dir: &Path) -> bool {
    let dir = std::env::current_dir().map_or_else(|_| dir.to_path_buf(), |cwd| cwd.join(dir));
    // Claude Code files its answer under the real folder, not under a link to it
    let real = crate::path::claude_cwd(&dir);
    let (dir, real) = (dir.to_string_lossy(), real.to_string_lossy());
    if crate::model::user_home()
        .is_some_and(|h| key(&h.to_string_lossy(), cfg!(windows)) == key(&dir, cfg!(windows)))
    {
        return true;
    }
    state_file()
        .and_then(|f| std::fs::read(f).ok())
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .is_some_and(|state| {
            trusted_in(&state, &dir, cfg!(windows)) || trusted_in(&state, &real, cfg!(windows))
        })
}

#[cfg(test)]
mod tests {
    use super::trusted_in;

    #[test]
    fn b900_only_an_accepted_folder_or_one_inside_it_is_trusted() {
        let state = serde_json::json!({ "projects": {
            "C:/mock/alpha": { "hasTrustDialogAccepted": true },
            "C:/mock/beta": { "hasTrustDialogAccepted": false },
        }});
        assert!(trusted_in(&state, r"C:\mock\alpha", true));
        assert!(trusted_in(&state, r"\\?\c:\Mock\Alpha\.claude\worktrees\x", true));
        assert!(!trusted_in(&state, r"C:\mock\alpha-2", true));
        assert!(!trusted_in(&state, r"C:\mock\beta", true));
        assert!(!trusted_in(&state, r"C:\mock", true));
        assert!(!trusted_in(&serde_json::json!({}), r"C:\mock\alpha", true));
        assert!(!trusted_in(&state, "C:/mock/Alpha", false)); // case counts outside Windows
    }
}
