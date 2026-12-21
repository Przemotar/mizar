//! B900: a repository from a zip can name a file on a server: a `.git` file with
//! `gitdir: //server/share/x`, or `core.worktree`, an include, an alternate, a worktree's record. Git
//! opens it on any read, and Windows then signs in to that server with the user's password hash, with no
//! click (the leak `path::is_remote_path` guards elsewhere). Such a repository gets no Git from Mizar.
//! Read as text, wide on purpose: a value that could be read as a network path counts as one.

use crate::path::is_remote_path;
use std::path::Path;

/// Included files are followed this deep; deeper is refused.
const INCLUDE_DEPTH: usize = 8;

/// Does the repository `dir` lies in send Git to a server, while `dir` itself is on this computer?
pub(crate) fn sends_git_to_a_server(dir: &Path) -> bool {
    if is_remote_path(&dir.to_string_lossy()) {
        return false; // a project on a share: its server is the user's own choice
    }
    for level in dir.ancestors() {
        if std::fs::symlink_metadata(level.join("HEAD")).is_ok() && git_dir_does(level) {
            return true;
        }
        let dot = level.join(".git");
        let Ok(meta) = std::fs::symlink_metadata(&dot) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            // read, never followed
            return std::fs::read_link(&dot).map_or(true, |to| is_remote_path(&to.to_string_lossy()))
                || git_dir_does(&dot);
        }
        if meta.is_dir() {
            return git_dir_does(&dot);
        }
        let text = read(&dot);
        let to = text.trim_start_matches('\u{feff}').trim();
        let to = to.strip_prefix("gitdir:").unwrap_or(to).trim();
        return is_remote_path(to) || git_dir_does(&level.join(to));
    }
    false
}

fn git_dir_does(git_dir: &Path) -> bool {
    let common = read(&git_dir.join("commondir"));
    let common = common.trim();
    if is_remote_path(common) {
        return true;
    }
    let common = git_dir.join(common);
    [git_dir, &common].into_iter().any(|d| {
        config_does(&d.join("config"), 0)
            || config_does(&d.join("config.worktree"), 0)
            || lists_a_server(&d.join("objects/info/alternates"))
    }) || std::fs::read_dir(common.join("worktrees"))
        .into_iter()
        .flatten()
        .flatten()
        .any(|w| lists_a_server(&w.path().join("gitdir")))
}

fn read(file: &Path) -> String {
    std::fs::read(file)
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default()
}

fn lists_a_server(file: &Path) -> bool {
    read(file).lines().any(|l| is_remote_path(&unquoted(l)))
}

/// A config value as Git reads it: no quotes, `\\` is one backslash.
fn unquoted(value: &str) -> String {
    value.trim().replace("\\\\", "\\").replace('"', "")
}

/// The keys whose value is a path Git opens. A URL (`remote.origin.url`) is opened by no read.
fn names_a_path(key: &str) -> bool {
    key == "worktree" || key.ends_with("path") || key.ends_with("file")
}

fn config_does(file: &Path, depth: usize) -> bool {
    let text = read(file).replace("\\\r\n", "").replace("\\\n", "");
    text.lines().any(|line| {
        line.match_indices('=').any(|(at, _)| {
            let key = line[..at].trim_end().to_ascii_lowercase();
            let key = key.rsplit([']', ' ', '\t']).next().unwrap_or("");
            if !names_a_path(key) {
                return false;
            }
            let value = unquoted(&line[at + 1..]);
            // `\\server` in a config is written `\\\\server`; a single pair is caught as well
            if is_remote_path(&value) || is_remote_path(&line[at + 1..].replace('"', "")) {
                return true;
            }
            key == "path"
                && !value.starts_with(['~', '%'])
                && (depth == INCLUDE_DEPTH
                    || config_does(&file.parent().unwrap_or(file).join(&value), depth + 1))
        })
    })
}

#[cfg(test)]
mod tests {
    use super::sends_git_to_a_server;
    use std::path::{Path, PathBuf};

    struct Tmp(PathBuf);
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn folder() -> Tmp {
        let dir = std::env::temp_dir().join(format!("lc-b900-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        Tmp(dir)
    }
    fn put(root: &Path, file: &str, text: &str) {
        let at = root.join(file);
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(at, text).unwrap();
    }

    #[test]
    fn b900_a_git_file_that_names_a_server_gets_no_git() {
        for text in [
            "gitdir: //host.invalid/s/x\n",
            "gitdir:\\\\host.invalid\\s\\x",
            "gitdir: \t //host.invalid/s/x\r\n",
        ] {
            let t = folder();
            put(&t.0, ".git", text);
            assert!(sends_git_to_a_server(&t.0), "{text:?}");
            assert!(
                sends_git_to_a_server(&t.0.join("src")),
                "{text:?} from a subfolder"
            );
        }
    }

    #[test]
    fn b900_a_config_that_names_a_server_gets_no_git() {
        for text in [
            "[core]\n\tworktree = //host.invalid/s\n",
            "[core] worktree=\"\\\\\\\\host.invalid\\\\s\"\n",
            "[include]\n\tpath = \"/\"/host.invalid/s\n",
            "[includeIf \"gitdir:a=b\"] path = //host.invalid/s\n",
            "[core]\n\tExcludesFile = \\\n//host.invalid/s\n",
            "[diff]\n\torderFile = //host.invalid/s\n",
        ] {
            let t = folder();
            put(&t.0, ".git/config", text);
            assert!(sends_git_to_a_server(&t.0), "{text:?}");
        }
        let t = folder();
        put(&t.0, ".git/config", "[include]\n\tpath = more\n");
        put(&t.0, ".git/more", "[core]\n\tattributesFile = //host.invalid/s\n");
        assert!(sends_git_to_a_server(&t.0), "through an include");
    }

    #[test]
    fn b900_the_other_files_git_follows() {
        for (file, text) in [
            (".git/commondir", "//host.invalid/s\n"),
            (".git/objects/info/alternates", "../x\n//host.invalid/s\n"),
            (".git/worktrees/w/gitdir", "//host.invalid/s/.git\n"),
        ] {
            let t = folder();
            put(&t.0, file, text);
            assert!(sends_git_to_a_server(&t.0), "{file}");
        }
    }

    #[test]
    fn b900_an_ordinary_repository_keeps_its_git() {
        let t = folder();
        assert!(!sends_git_to_a_server(&t.0), "no repository");
        put(
            &t.0,
            ".git/config",
            "[core]\n\tbare = false\n\thooksPath = .husky\n[remote \"origin\"]\n\turl = //host.invalid/s/x.git\n\
             [include]\n\tpath = more\n[extensions]\n\tworktreeConfig = true\n",
        );
        put(&t.0, ".git/worktrees/w/gitdir", "C:/mock/alpha/.git\n");
        assert!(!sends_git_to_a_server(&t.0));
        put(&t.0, "wt/.git", "gitdir: ../.git/worktrees/w\n");
        put(&t.0, ".git/worktrees/w/commondir", "../..\n");
        assert!(!sends_git_to_a_server(&t.0.join("wt")), "a linked worktree");
    }
}
