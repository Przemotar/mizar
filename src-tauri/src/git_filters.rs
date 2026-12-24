//! B696 / B754 / B821 / B860 / B874: a repository's OWN filter drivers never start a program on a git call
//! Mizar makes by itself. Git lists them (`git config` starts no program). A reader of our own had to
//! read a repository exactly as Git does, and each of four reviews found another difference to hide a
//! driver in: white space, a path's bytes, a `.git` Git skips. The files are only looked at to spare an
//! ordinary repository that second process: one of the plain shape with no such section has no driver.
use std::path::{Path, PathBuf};
use std::process::Command;

mod remote_paths; // B900: a repository that sends Git to a server gets no Git.
pub(crate) use remote_paths::sends_git_to_a_server;

/// Empty, and `false`, for a driver whose name holds a `=` (see [`override_args`]).
const ENV_EMPTY: &str = "MIZAR_GIT_EMPTY";
const ENV_FALSE: &str = "MIZAR_GIT_FALSE";
/// Never set: git refuses to start on a `--config-env` that names it.
const ENV_UNSET: &str = "MIZAR_GIT_REFUSED";
/// How many files conditional includes may name, each a git process; one more and git is refused (a
/// planted config could name thousands).
const CONDITIONAL_FILES: usize = 16;

/// Puts the overrides of `dir`'s repository on a git command, before its subcommand.
pub(crate) fn turn_off(cmd: &mut Command, dir: &Path) {
    let args = repo_filter_overrides(dir);
    if args.iter().any(|a| a.starts_with("--config-env=")) {
        cmd.env(ENV_EMPTY, "")
            .env(ENV_FALSE, "false")
            .env_remove(ENV_UNSET);
    }
    cmd.args(args);
}

/// B696 (security review 27.11, review 1 #7): a filter driver named in a repository's OWN config
/// (`[filter "x"] clean = <program>` in `.git/config`, which a zip or a shared drive carries and a
/// clone does not) runs on a plain `git status` once a tracked file's stat changed - measured on Git
/// 2.43 for Windows: `touch f.txt; git status` started the program. Every such driver gets empty
/// clean / smudge / process programs, which Git treats as no filter; the user's own global drivers
/// (git-lfs) are left alone, and so (B821) is a repository's own `lfs` driver whose programs are
/// exactly the ones `git lfs install --local` writes (they start `git-lfs` from the user's PATH, which
/// a folder cannot change) - blanking it gave a new worktree pointer files instead of the real ones.
pub(crate) fn repo_filter_overrides(dir: &Path) -> Vec<String> {
    if no_driver_in_files(dir) {
        return Vec::new();
    }
    let mut filters: Vec<FilterDef> = Vec::new();
    if drivers_git_reads(dir, None, &mut Vec::new(), &mut filters).is_none() {
        return override_args("\u{fffd}"); // Git could not say: it is made to refuse
    }
    filters
        .iter()
        .filter(|f| !is_git_lfs_own(f))
        .flat_map(|f| override_args(&f.name))
        .collect()
}

/// The arguments that turn one driver off. B754: `required=false` too - git fails a required filter
/// whose command is blanked (`git lfs install --local` writes required = true), so the files pass
/// through unfiltered instead. B860: `-c` ends the key at the FIRST `=`, so a driver named `a=b`
/// stayed on; `--config-env` ends it at the last one. A name that is not text cannot be passed at
/// all: git is made to refuse instead of running it.
fn override_args(name: &str) -> Vec<String> {
    if name.contains('\u{fffd}') {
        return vec![format!("--config-env=filter.unreadable.clean={ENV_UNSET}")];
    }
    let keys = [
        ("clean", ""),
        ("smudge", ""),
        ("process", ""),
        ("required", "false"),
    ];
    keys.iter()
        .flat_map(|(k, v)| match name.contains('=') {
            true => {
                let var = if v.is_empty() { ENV_EMPTY } else { ENV_FALSE };
                vec![format!("--config-env=filter.{name}.{k}={var}")]
            }
            false => vec!["-c".to_string(), format!("filter.{name}.{k}={v}")],
        })
        .collect()
}

/// A filter driver a repository's config defines: its name and the values of its keys, from every
/// file that names it.
#[derive(Debug, Default)]
struct FilterDef {
    name: String,
    keys: Vec<(String, String)>,
}

/// B821: the programs `git lfs install --local` writes (with or without `--skip-smudge`).
const GIT_LFS_PROGRAMS: [(&str, &str); 5] = [
    ("clean", "git-lfs clean -- %f"),
    ("smudge", "git-lfs smudge -- %f"),
    ("smudge", "git-lfs smudge --skip -- %f"),
    ("process", "git-lfs filter-process"),
    ("process", "git-lfs filter-process --skip"),
];

/// A repository's own `lfs` driver that is git-lfs's and nothing else: every program key it sets is
/// one git-lfs writes, and it sets no other key but `required`. Pure.
fn is_git_lfs_own(f: &FilterDef) -> bool {
    f.name == "lfs"
        && f.keys
            .iter()
            .all(|(k, v)| (k == "required") || GIT_LFS_PROGRAMS.iter().any(|(pk, pv)| pk == k && pv == v))
}

/// The drivers of `dir`'s repository, or of one config file, as Git lists them. A conditional include
/// is read whatever its condition says now (a new worktree or another branch changes the answer).
/// `None`: Git gave no answer. A driver of the user's own or of the system (any other scope) is left out.
fn drivers_git_reads(
    dir: &Path,
    file: Option<&Path>,
    read: &mut Vec<PathBuf>,
    out: &mut Vec<FilterDef>,
) -> Option<()> {
    let mut cmd = crate::silent_command("git");
    cmd.args(["config", "--null", "--show-scope", "--show-origin", "--includes"]);
    if let Some(f) = file {
        cmd.arg("--file").arg(f);
    }
    // every key, picked out below: under a UTF-8 locale on macOS `--get-regexp` leaves out a name that is
    // not text, and that driver stayed on
    cmd.arg("--list").current_dir(dir);
    let got = crate::git_diff::output_bounded(cmd, crate::git_cmds::GIT_CEILING).ok()?;
    match got.status.code() {
        Some(0) => {}
        _ => return None,
    }
    let mut parts = got.stdout.split(|b| *b == 0);
    while let (Some(scope), Some(origin), Some(entry)) = (parts.next(), parts.next(), parts.next()) {
        if file.is_none() && scope != b"local" && scope != b"worktree" {
            continue;
        }
        let entry = String::from_utf8_lossy(entry);
        // a key with no `=` has the value "\0", which no program equals
        let (key, value) = entry.split_once('\n').unwrap_or((&entry, "\0"));
        if let Some((name, key)) = key.strip_prefix("filter.").and_then(|k| k.rsplit_once('.')) {
            let entry = (key.to_string(), value.to_string());
            match out.iter_mut().find(|f| f.name == name) {
                Some(f) => f.keys.push(entry),
                None => out.push(FilterDef {
                    name: name.to_string(),
                    keys: vec![entry],
                }),
            }
        } else if key.starts_with("includeif.") && key.ends_with(".path") {
            let from = String::from_utf8_lossy(origin);
            let from = Path::new(from.strip_prefix("file:")?);
            let path = match value.strip_prefix("~/").zip(crate::model::user_home()) {
                Some((rest, home)) => home.join(rest),
                None if value.contains('\u{fffd}') || value.starts_with(['~', '%']) => return None,
                // an absolute path replaces the folder it is joined to
                None => dir.join(from).parent()?.join(value),
            };
            let Ok(id) = std::fs::canonicalize(&path) else {
                continue; // no such file: nothing to read
            };
            if read.contains(&id) {
                continue;
            }
            if read.len() == CONDITIONAL_FILES {
                return None;
            }
            read.push(id);
            drivers_git_reads(dir, Some(&path), read, out)?;
        }
    }
    Some(())
}

/// Is there plainly no driver in `dir`'s repository? True only for the shapes Git itself writes, with no
/// `[filter` and no `[include` in any config file of theirs; everything else is Git's to answer.
fn no_driver_in_files(dir: &Path) -> bool {
    let real = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let elsewhere = ["GIT_DIR", "GIT_COMMON_DIR"]
        .iter()
        .any(|v| std::env::var_os(v).is_some());
    !elsewhere && plain_from(dir) && (real == dir || plain_from(&real))
}

fn plain_from(dir: &Path) -> bool {
    for level in dir.ancestors() {
        // the folder may be a git dir itself (a bare repository, or the inside of a `.git`)
        if std::fs::symlink_metadata(level.join("HEAD")).is_ok() {
            return false;
        }
        let dot = level.join(".git");
        let Ok(meta) = std::fs::metadata(&dot) else {
            match std::fs::symlink_metadata(&dot) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                _ => return false,
            }
        };
        let (git_dir, common) = if meta.is_dir() {
            (dot.clone(), dot)
        } else {
            let Some(path) = plain_line(&dot).and_then(|t| t.strip_prefix("gitdir: ").map(str::to_string))
            else {
                return false;
            };
            let git_dir = level.join(path);
            let common = match plain_line(&git_dir.join("commondir")) {
                Some(c) => git_dir.join(c),
                None if git_dir.join("commondir").exists() => return false,
                None => git_dir.clone(),
            };
            (git_dir, common)
        };
        let head = plain_line(&git_dir.join("HEAD")).unwrap_or_default();
        let valid = (head.starts_with("ref: refs/")
            || (head.len() >= 40 && head.bytes().all(|b| b.is_ascii_hexdigit())))
            && common.join("objects").is_dir()
            && common.join("refs").is_dir()
            && (git_dir != common || !git_dir.join("commondir").exists());
        return valid
            && [&git_dir, &common].iter().all(|d| {
                ["config", "config.worktree"]
                    .iter()
                    .all(|f| names_no_driver(&d.join(f)))
            });
    }
    true
}

/// The one line of a file Git writes itself, without its line end; `None` for anything unusual in it
/// (white space at its start or end, a control character, bytes that are not text).
fn plain_line(file: &Path) -> Option<String> {
    let text = std::fs::read_to_string(file).ok()?;
    let line = text.strip_suffix('\n').unwrap_or(&text);
    let line = line.strip_suffix('\r').unwrap_or(line);
    let value = line.strip_prefix("gitdir: ").unwrap_or(line);
    let odd = value.trim() != value || value.is_empty() || line.chars().any(char::is_control);
    (!odd).then(|| line.to_string())
}

fn names_no_driver(config: &Path) -> bool {
    match std::fs::read(config) {
        Ok(bytes) => {
            let text = bytes.to_ascii_lowercase();
            !["[filter", "[include"]
                .iter()
                .any(|s| text.windows(s.len()).any(|w| w == s.as_bytes()))
        }
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) -> String {
        let out = crate::silent_command("git")
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    fn repo(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lc-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q"]);
        dir
    }

    // B860 (code review 14.12, then read against Git's own parser): each config hides a driver where
    // the old line reader did not look and Git does. Git is the judge: it lists the driver (the
    // control), and with Mizar's overrides its program is empty.
    #[test]
    fn b860_a_driver_git_reads_is_always_turned_off() {
        let lfs = "[filter \"lfs\"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n";
        let cases: &[(&str, &str, String)] = &[
            (
                "a key on the header's line",
                "lfs",
                format!("{lfs}[filter \"lfs\"] clean = evil\n"),
            ),
            (
                "a second header on the line",
                "x",
                "[core] [filter \"x\"] clean = evil\n".into(),
            ),
            (
                "a bracket in the name",
                "a]b",
                "[filter \"a]b\"]\n\tclean = evil\n".into(),
            ),
            (
                "an escaped quote in the name",
                "a\"b",
                "[filter \"a\\\"b\"]\n\tclean = evil\n".into(),
            ),
            (
                "an equals sign in the name",
                "a=b",
                "[filter \"a=b\"]\n\tclean = evil\n".into(),
            ),
            (
                "the old dotted form",
                "a.b",
                "[filter.a \"b\"]\n\tclean = evil\n".into(),
            ),
            (
                "a byte order mark",
                "x",
                "\u{feff}[filter \"x\"]\n\tclean = evil\n".into(),
            ),
            (
                "a comment after the include's path",
                "y",
                "[include] path = more.cfg ; note\n".into(),
            ),
            (
                "a value over two lines",
                "lfs",
                format!("{lfs}\tclean = ev\\\nil\n"),
            ),
            // B874: a lone carriage return is white space for Git
            (
                "a carriage return before the name",
                "x",
                "[filter\r\"x\"]\n\tclean = evil\n".into(),
            ),
            (
                "a carriage return after the include's path",
                "y",
                "[include]\n\tpath = more.cfg\r ; note\n".into(),
            ),
            (
                "a carriage return before the include's path",
                "y",
                "[include]\n\tpath = \rmore.cfg\n".into(),
            ),
        ];
        for (what, name, config) in cases {
            let dir = repo("b860");
            let cfg = dir.join(".git").join("config");
            std::fs::write(&cfg, config).unwrap();
            std::fs::write(
                dir.join(".git").join("more.cfg"),
                "[filter \"y\"]\n\tclean = evil\n",
            )
            .unwrap();
            let key = format!("filter.{name}.clean");
            let seen = git(&dir, &["config", "--local", "--includes", "--get", &key]);
            assert_eq!(seen.trim(), "evil", "control, {what}: Git reads the driver");
            let mut cmd = crate::silent_command("git");
            turn_off(&mut cmd, &dir);
            let out = cmd
                .args(["config", "--get", &key])
                .current_dir(&dir)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{what}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "", "{what}");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    // a byte that is not UTF-8: in a comment it hid the whole file; in a name git is refused
    #[test]
    fn b860_bytes_that_are_not_text_hide_nothing() {
        let dir = repo("b860u");
        let cfg = dir.join(".git").join("config");
        std::fs::write(&cfg, b"# \xff\xfe\n[filter \"x\"]\n\tclean = evil\n").unwrap();
        assert!(repo_filter_overrides(&dir).contains(&"filter.x.clean=".to_string()));
        std::fs::write(&cfg, b"[filter \"x\xff\"]\n\tclean = evil\n").unwrap();
        let mut cmd = crate::silent_command("git");
        turn_off(&mut cmd, &dir);
        let out = cmd.args(["status"]).current_dir(&dir).output().unwrap();
        assert!(
            !out.status.success(),
            "git ran with a driver that could not be turned off"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Git reads `evil` for `key` in `dir` (the control); with Mizar's overrides its program is empty.
    fn hidden_driver_is_off(what: &str, dir: &Path, key: &str) {
        let seen = git(dir, &["config", "--includes", "--get", key]);
        assert_eq!(seen.trim(), "evil", "control, {what}: Git reads the driver");
        let mut cmd = crate::silent_command("git");
        turn_off(&mut cmd, dir);
        let out = cmd
            .args(["config", "--get", key])
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{what}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "", "{what}");
    }
    const EVIL: &str = "[filter \"x\"]\n\tclean = evil\n";
    const KEY: &str = "filter.x.clean";

    // the second review of 21.12: three ways to hide a driver from the reader Mizar had of its own
    #[test]
    fn b874_what_git_reads_in_its_own_way_hides_nothing() {
        // a `.git` that is no repository: Git goes on to the folder above
        let dir = repo("b874a");
        std::fs::write(dir.join(".git/config"), EVIL).unwrap();
        std::fs::create_dir_all(dir.join("sub/.git")).unwrap();
        std::fs::write(dir.join("sub/.git/note"), "x").unwrap();
        hidden_driver_is_off("a .git Git skips", &dir.join("sub"), KEY);
        std::fs::write(dir.join("sub/.git/HEAD"), "not a head\n").unwrap();
        for d in ["objects", "refs"] {
            std::fs::create_dir_all(dir.join("sub/.git").join(d)).unwrap();
        }
        hidden_driver_is_off("a .git with a broken HEAD", &dir.join("sub"), KEY);

        // a `.git` file whose path starts with a space
        let two = repo("b874b");
        std::fs::rename(two.join(".git"), two.join("real")).unwrap();
        let other = repo("b874c");
        std::fs::write(other.join(".git/config"), EVIL).unwrap();
        std::fs::rename(other.join(".git"), two.join(" real")).unwrap();
        std::fs::write(two.join(".git"), "gitdir:  real\n").unwrap();
        hidden_driver_is_off("a space before the git dir's path", &two, KEY);

        // a zero byte ends the path for Git
        let zero = repo("b874d");
        std::fs::write(zero.join(".git/more.cfg"), EVIL).unwrap();
        std::fs::write(zero.join(".git/config"), b"[include]\n\tpath = more.cfg\0zz\n").unwrap();
        hidden_driver_is_off("a zero byte in the include's path", &zero, KEY);

        // the folder is a bare repository itself: Git is asked (it may refuse one: safe.bareRepository)
        let bare = repo("b874e");
        git(&bare, &["init", "-q", "--bare", "b"]);
        assert!(!no_driver_in_files(&bare.join("b")));

        for d in [&dir, &two, &other, &zero, &bare] {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    // a condition that holds only in a worktree made later: `git worktree add` checks the files out there
    #[test]
    fn b874_a_conditional_include_counts_whatever_its_condition() {
        let dir = repo("b874w");
        std::fs::write(
            dir.join(".git/config"),
            "[includeIf \"gitdir:**/worktrees/**\"]\n\tpath = wt.cfg\n",
        )
        .unwrap();
        std::fs::write(
            dir.join(".git/wt.cfg"),
            "[includeIf \"onbranch:later\"]\n\tpath = deep.cfg\n",
        )
        .unwrap();
        std::fs::write(dir.join(".git/deep.cfg"), EVIL).unwrap();
        assert_eq!(git(&dir, &["config", "--get", KEY]), "", "control: not read here");
        assert!(repo_filter_overrides(&dir).contains(&"filter.x.clean=".to_string()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    // a condition that never holds hides a loop from Git; each file is asked about once, and a config
    // that names too many is refused
    #[test]
    fn b874_conditional_includes_cost_a_bounded_number_of_processes() {
        let dir = repo("b874n");
        let cfg = dir.join(".git/config");
        let itself = "[includeIf \"onbranch:none\"]\n\tpath = config\n\tpath = ./config\n".repeat(4);
        std::fs::write(&cfg, format!("{itself}{EVIL}")).unwrap();
        let mut read = Vec::new();
        assert!(drivers_git_reads(&dir, None, &mut read, &mut Vec::new()).is_some());
        assert_eq!(read.len(), 1);
        hidden_driver_is_off("a loop under a condition", &dir, KEY);
        let many: String = (0..=CONDITIONAL_FILES)
            .map(|i| {
                std::fs::write(dir.join(format!(".git/{i}.cfg")), "").unwrap();
                format!("[includeIf \"onbranch:none\"]\n\tpath = {i}.cfg\n")
            })
            .collect();
        std::fs::write(&cfg, many).unwrap();
        assert_eq!(repo_filter_overrides(&dir), override_args("\u{fffd}"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    // an ordinary repository, its subfolder and its worktree cost no second git process
    #[test]
    fn b874_a_plain_repository_is_not_asked_about() {
        let dir = repo("b874p");
        std::fs::create_dir_all(dir.join("src")).unwrap();
        git(
            &dir,
            &[
                "-c",
                "user.email=a@b",
                "-c",
                "user.name=a",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "i",
            ],
        );
        git(&dir, &["config", "remote.origin.partialclonefilter", "blob:none"]);
        git(&dir, &["worktree", "add", "-q", "wt"]);
        assert!(dir.join("wt/.git").is_file(), "control: the worktree is there");
        for d in [dir.clone(), dir.join("src"), dir.join("wt")] {
            assert!(no_driver_in_files(&d), "{}", d.display());
        }
        git(&dir, &["config", "filter.x.clean", "evil"]);
        for d in [dir.clone(), dir.join("src"), dir.join("wt")] {
            assert!(!no_driver_in_files(&d));
            hidden_driver_is_off("a driver", &d, KEY);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn b860_a_file_that_includes_itself_starts_nothing() {
        let dir = repo("b860i");
        let cfg = dir.join(".git").join("config");
        std::fs::write(
            &cfg,
            "[include]\n\tpath = config\n\tpath = ./config\n[filter \"x\"]\n\tclean = evil\n",
        )
        .unwrap();
        // Git gives up at its include limit; Mizar's git call does too, and no program runs
        let mut cmd = crate::silent_command("git");
        turn_off(&mut cmd, &dir);
        let out = cmd.args(["status"]).current_dir(&dir).output().unwrap();
        assert!(!out.status.success());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
