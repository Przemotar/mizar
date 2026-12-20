//! B696 / B754 / B821 / B860: a repository's OWN filter drivers never start a program on a git call
//! Mizar makes by itself. Files only, never git: the repository's config is read the way Git reads it
//! (config.c), because every difference between the two readers is a place to hide a driver.
use std::path::{Path, PathBuf};
use std::process::Command;

/// Empty, and `false`, for a driver whose name holds a `=` (see [`override_args`]).
const ENV_EMPTY: &str = "MIZAR_GIT_EMPTY";
const ENV_FALSE: &str = "MIZAR_GIT_FALSE";
/// Never set: git refuses to start on a `--config-env` that names it.
const ENV_UNSET: &str = "MIZAR_GIT_REFUSED";
/// How deep Git itself follows includes.
const INCLUDE_DEPTH: u8 = 10;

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
    let Some(git_dir) = git_dir_of(dir) else {
        return Vec::new();
    };
    let mut configs = vec![git_dir.join("config"), git_dir.join("config.worktree")];
    if let Ok(common) = std::fs::read_to_string(git_dir.join("commondir")) {
        configs.push(git_dir.join(common.trim()).join("config"));
    }
    let mut filters: Vec<FilterDef> = Vec::new();
    let mut read: Vec<PathBuf> = Vec::new();
    for c in configs {
        filters_in(&c, 0, &mut read, &mut filters);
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

/// The repository's git dir: `<dir or an ancestor>/.git`, or where a `.git` file (`gitdir: <path>`,
/// a linked worktree or a submodule) points.
fn git_dir_of(dir: &Path) -> Option<PathBuf> {
    let at = dir.ancestors().find(|d| d.join(".git").exists())?;
    let dot = at.join(".git");
    if dot.is_dir() {
        return Some(dot);
    }
    let text = std::fs::read_to_string(&dot).ok()?;
    let path = text.trim().strip_prefix("gitdir:")?.trim();
    Some(at.join(path))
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

/// The filter drivers a config file defines, and those of the files it includes (`[include]` and
/// every `[includeIf ...]`, whatever its condition). `read`: the files already read, each once.
fn filters_in(file: &Path, depth: u8, read: &mut Vec<PathBuf>, out: &mut Vec<FilterDef>) {
    let id = std::fs::canonicalize(file).unwrap_or_else(|_| file.to_path_buf());
    if depth > INCLUDE_DEPTH || read.contains(&id) {
        return;
    }
    read.push(id);
    let Ok(bytes) = std::fs::read(file) else {
        return;
    };
    for (section, key, value) in entries(&String::from_utf8_lossy(&bytes)) {
        if let Some(name) = section.strip_prefix("filter.") {
            match out.iter_mut().find(|f| f.name == name) {
                Some(f) => f.keys.push((key, value)),
                None => out.push(FilterDef {
                    name: name.to_string(),
                    keys: vec![(key, value)],
                }),
            }
        } else if (section == "include" || section.starts_with("includeif.")) && key == "path" {
            let path = match value.strip_prefix("~/").zip(crate::model::user_home()) {
                Some((rest, home)) => home.join(rest),
                // an absolute path replaces the folder it is joined to
                None => file.parent().unwrap_or(Path::new("")).join(&value),
            };
            filters_in(&path, depth + 1, read, out);
        }
    }
}

/// A config's entries as (section, key, value): the section's and the key's names in lower case, a
/// subsection after a dot as written; a key with no `=` has the value `"\0"`, which no program
/// equals. Reading stops at a line Git calls bad (Git then runs nothing at all). Pure.
fn entries(text: &str) -> Vec<(String, String, String)> {
    let mut r = Reader(text.strip_prefix('\u{feff}').unwrap_or(text).chars().peekable());
    let mut out = Vec::new();
    let mut section = String::new();
    while let Some(c) = r.next() {
        match c {
            '#' | ';' => while r.next().is_some_and(|c| c != '\n') {},
            // a header may be followed by a key, or another header, on its own line
            '[' => match r.section() {
                Some(s) => section = s,
                None => return out,
            },
            c if c.is_ascii_alphabetic() => match r.key_and_value(c) {
                Some((k, v)) => out.push((section.clone(), k, v)),
                None => return out,
            },
            c if c.is_ascii_whitespace() => {}
            _ => return out,
        }
    }
    out
}

struct Reader<'a>(std::iter::Peekable<std::str::Chars<'a>>);

impl Reader<'_> {
    /// The next character, a CRLF as one line end.
    fn next(&mut self) -> Option<char> {
        match self.0.next() {
            Some('\r') if self.0.peek() == Some(&'\n') => self.0.next(),
            c => c,
        }
    }

    /// The next character, the end of the file as a line end.
    fn next_or_eol(&mut self) -> char {
        self.next().unwrap_or('\n')
    }

    /// A header after its `[`: `name`, `name.sub` or `name "sub"`, up to its `]`.
    fn section(&mut self) -> Option<String> {
        let mut name = String::new();
        let mut c = self.next()?;
        while c.is_ascii_alphanumeric() || c == '-' || c == '.' {
            name.push(c.to_ascii_lowercase());
            c = self.next()?;
        }
        if c == ']' {
            return Some(name);
        }
        while c == ' ' || c == '\t' {
            c = self.next()?;
        }
        if c != '"' {
            return None;
        }
        name.push('.');
        loop {
            match self.next_or_eol() {
                '\n' => return None,
                '"' => break,
                '\\' => match self.next_or_eol() {
                    '\n' => return None,
                    c => name.push(c),
                },
                c => name.push(c),
            }
        }
        (self.next()? == ']').then_some(name)
    }

    fn key_and_value(&mut self, first: char) -> Option<(String, String)> {
        let mut key = first.to_ascii_lowercase().to_string();
        let mut c = self.next_or_eol();
        while c.is_ascii_alphanumeric() || c == '-' {
            key.push(c.to_ascii_lowercase());
            c = self.next_or_eol();
        }
        while c == ' ' || c == '\t' {
            c = self.next_or_eol();
        }
        match c {
            '\n' => Some((key, "\0".to_string())),
            '=' => self.value().map(|v| (key, v)),
            _ => None,
        }
    }

    fn value(&mut self) -> Option<String> {
        let (mut out, mut spaces) = (String::new(), String::new());
        let (mut quoted, mut comment) = (false, false);
        loop {
            let c = self.next_or_eol();
            match c {
                '\n' => return (!quoted).then_some(out),
                _ if comment => continue,
                ' ' | '\t' if !quoted => {
                    if !out.is_empty() {
                        spaces.push(c);
                    }
                    continue;
                }
                '#' | ';' if !quoted => {
                    comment = true;
                    continue;
                }
                _ => out.push_str(&std::mem::take(&mut spaces)),
            }
            match c {
                '"' => quoted = !quoted,
                '\\' => match self.next_or_eol() {
                    '\n' => {}
                    't' => out.push('\t'),
                    'b' => out.push('\u{8}'),
                    'n' => out.push('\n'),
                    c @ ('\\' | '"') => out.push(c),
                    _ => return None,
                },
                c => out.push(c),
            }
        }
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

    #[test]
    fn b860_a_file_that_includes_itself_is_read_once() {
        let dir = repo("b860i");
        let cfg = dir.join(".git").join("config");
        std::fs::write(
            &cfg,
            "[include]\n\tpath = config\n\tpath = ./config\n[filter \"x\"]\n\tclean = evil\n",
        )
        .unwrap();
        assert_eq!(repo_filter_overrides(&dir).len(), 8);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
