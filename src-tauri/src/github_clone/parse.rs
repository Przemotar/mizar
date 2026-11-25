// B144 (owner 2026-10-13, variant B): the pure half of "Add project" from GitHub. Every function
// here takes plain strings / paths and returns plain values, so the rules (what a field means,
// which origin is "the same repository", what git's progress says, where a clone goes) are unit
// tested without git, gh or a Tauri app. `github_clone.rs` holds the processes and the commands.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

// ---- what the field means ---------------------------------------------------------------------

/// What the dialog's one field holds. The TypeScript twin is `classifyField` in
/// `src/lib/add-project.ts`; both read `src/lib/__tests__/github-field-cases.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum FieldKind {
    Empty,
    /// An absolute folder path (`/…`, `~/…`, `C:\…`, `\\server\…`), trimmed.
    Path(String),
    /// A GitHub repository, case kept as typed, `.git` dropped.
    Repo {
        owner: String,
        name: String,
    },
    /// Anything else filters the list.
    Filter,
}

pub(crate) fn classify_field(input: &str) -> FieldKind {
    let s = input.trim();
    if s.is_empty() {
        return FieldKind::Empty;
    }
    if is_absolute_path(s) {
        return FieldKind::Path(s.to_string());
    }
    if let Some((owner, name)) = parse_github_url(s).or_else(|| parse_slug(s)) {
        return FieldKind::Repo { owner, name };
    }
    FieldKind::Filter
}

/// `/…`, `~`, `~/…`, `C:\…` / `C:/…`, `\\server\…`.
fn is_absolute_path(s: &str) -> bool {
    let b = s.as_bytes();
    s.starts_with('/')
        || s == "~"
        || s.starts_with("~/")
        || s.starts_with("~\\")
        || s.starts_with("\\\\")
        || (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/'))
}

/// A GitHub account or organisation: letters, digits and hyphens, 1-39 long, no leading hyphen.
fn valid_owner(o: &str) -> bool {
    (1..=39).contains(&o.len())
        && !o.starts_with('-')
        && o.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// A repository name: letters, digits, `.`, `_`, `-`, 1-100 long, never `.` or `..`.
fn valid_name(n: &str) -> bool {
    (1..=100).contains(&n.len())
        && n != "."
        && n != ".."
        && n.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn owner_name(owner: &str, name: &str) -> Option<(String, String)> {
    let name = name.strip_suffix(".git").unwrap_or(name);
    (valid_owner(owner) && valid_name(name)).then(|| (owner.to_string(), name.to_string()))
}

/// `owner/name` typed as is.
fn parse_slug(s: &str) -> Option<(String, String)> {
    let (owner, name) = s.split_once('/')?;
    if name.contains('/') {
        return None;
    }
    owner_name(owner, name)
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let head = s.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix).then(|| &s[prefix.len()..])
}

/// `owner/name` of a GitHub URL in any form git or a browser uses (https, http, ssh, `git@`,
/// with or without `www.`, `.git`, a trailing slash, a `/tree/...` tail, a query or a fragment).
/// None for another host or anything that is not a repository URL.
pub(crate) fn parse_github_url(s: &str) -> Option<(String, String)> {
    let s = s.trim();
    if s.is_empty() || s.chars().any(char::is_whitespace) {
        return None;
    }
    let path = if let Some(rest) = strip_prefix_ci(s, "git@github.com:") {
        rest
    } else {
        let mut t = s;
        for scheme in ["https://", "http://", "ssh://", "git+ssh://", "git://"] {
            if let Some(rest) = strip_prefix_ci(t, scheme) {
                t = rest;
                break;
            }
        }
        let (authority, path) = t.split_once('/')?;
        // user info (`git@`, `user:token@`) and a port (`:22`) are not part of the host
        let host = authority.rsplit('@').next().unwrap_or(authority);
        let host = host.split(':').next().unwrap_or(host).to_ascii_lowercase();
        if host != "github.com" && host != "www.github.com" {
            return None;
        }
        path
    };
    let path = path.split(['?', '#']).next().unwrap_or(path);
    let mut parts = path.split('/').filter(|p| !p.is_empty());
    let owner = parts.next()?;
    let name = parts.next()?;
    owner_name(owner, name)
}

/// An origin as `owner/name`, lowercase - the key "already cloned" is matched on. None for a
/// remote that is not on github.com.
pub(crate) fn normalize_origin(remote: &str) -> Option<String> {
    parse_github_url(remote).map(|(o, n)| format!("{o}/{n}").to_ascii_lowercase())
}

// ---- git clone --progress ---------------------------------------------------------------------

/// One progress report from `git clone --progress` (its stderr).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct GitProgress {
    /// "Receiving objects", "Resolving deltas", "Counting objects", ...
    pub phase: String,
    pub percent: Option<u8>,
    /// "12.40 MiB", as git prints it.
    pub size: Option<String>,
    /// "3.10 MiB/s", as git prints it.
    pub speed: Option<String>,
}

pub(crate) fn parse_progress_line(line: &str) -> Option<GitProgress> {
    let l = line.trim();
    let l = l.strip_prefix("remote:").map(str::trim_start).unwrap_or(l);
    let (phase, rest) = l.split_once(':')?;
    // "Receiving objects", never "fatal" / "warning" / "Cloning into 'x'..."
    if !phase.starts_with(|c: char| c.is_ascii_uppercase())
        || !phase.chars().all(|c| c.is_ascii_alphabetic() || c == ' ')
    {
        return None;
    }
    let rest = rest.trim();
    let rest = rest.strip_suffix(", done.").unwrap_or(rest).trim();
    let (percent, tail) = match rest.split_once('%') {
        Some((p, after)) => (Some(p.trim().parse::<u8>().ok()?), after),
        None if rest.starts_with(|c: char| c.is_ascii_digit()) => (None, ""),
        None => return None,
    };
    // after "(640/1000), " comes "12.40 MiB | 3.10 MiB/s"
    let sizes = tail.split_once("),").map(|(_, s)| s.trim()).unwrap_or("");
    let mut it = sizes.split('|').map(str::trim).filter(|s| !s.is_empty());
    Some(GitProgress {
        phase: phase.trim().to_string(),
        percent,
        size: it.next().map(String::from),
        speed: it.next().map(String::from),
    })
}

/// git redraws a progress line with `\r` and ends it with `\n`: both end a report.
pub(crate) fn split_progress_chunks(buf: &str) -> Vec<&str> {
    buf.split(['\r', '\n']).filter(|s| !s.is_empty()).collect()
}

// ---- gh -----------------------------------------------------------------------------------------

/// `line` without terminal colour codes (`ESC [ ... letter`): gh bolds the code when it thinks it
/// talks to a terminal.
pub(crate) fn strip_ansi(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for d in chars.by_ref() {
                if d.is_ascii_alphabetic() {
                    break;
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

/// The code in gh's "! First copy your one-time code: 8F3C-21AB".
pub(crate) fn parse_one_time_code(line: &str) -> Option<String> {
    const MARK: &str = "one-time code:";
    let line = strip_ansi(line);
    let at = line.to_ascii_lowercase().find(MARK)?;
    let code = line[at + MARK.len()..]
        .split_whitespace()
        .next()?
        .to_ascii_uppercase();
    let b = code.as_bytes();
    let ok = b.len() == 9
        && b[4] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || c.is_ascii_alphanumeric());
    ok.then_some(code)
}

/// The page gh names in "Open this URL to continue in your web browser: <url>" - what it prints
/// instead of opening a browser when its output is a pipe. Only a github.com page counts.
pub(crate) fn parse_device_url(line: &str) -> Option<String> {
    let line = strip_ansi(line);
    let at = line.find("https://github.com/")?;
    let url = line[at..].split_whitespace().next()?;
    Some(url.to_string())
}

/// The account in `gh auth status` ("Logged in to github.com account mock-user (keyring)", or
/// the older "Logged in to github.com as mock-user (oauth_token)").
pub(crate) fn parse_gh_login(status: &str) -> Option<String> {
    for line in status.lines() {
        let Some(at) = line.find("Logged in to ") else {
            continue;
        };
        let words: Vec<&str> = line[at..].split_whitespace().collect();
        if let Some(i) = words.iter().position(|w| *w == "account" || *w == "as") {
            if let Some(login) = words.get(i + 1).filter(|w| valid_owner(w)) {
                return Some((*login).to_string());
            }
        }
    }
    None
}

/// One repository from `gh repo list --json nameWithOwner,description,isPrivate,pushedAt,url`.
/// The same camelCase names go to the dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GhRepo {
    pub name_with_owner: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub is_private: bool,
    #[serde(default)]
    pub pushed_at: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
}

/// The user's list and each org's, merged (a repository listed twice is kept once) and sorted by
/// last push, newest first.
pub(crate) fn merge_repos(lists: Vec<Vec<GhRepo>>) -> Vec<GhRepo> {
    let mut seen = std::collections::HashSet::new();
    let mut out: Vec<GhRepo> = lists
        .into_iter()
        .flatten()
        .filter(|r| seen.insert(r.name_with_owner.to_ascii_lowercase()))
        .collect();
    // ISO-8601 stamps from one API sort as text; a repository never pushed goes last.
    out.sort_by(|a, b| b.pushed_at.cmp(&a.pushed_at));
    out
}

/// The command that installs gh on this OS, for the "not installed" row.
pub(crate) fn install_hint(os: &str) -> String {
    match os {
        "macos" => "brew install gh".into(),
        "windows" => "winget install GitHub.cli".into(),
        // Linux: one command per distribution; the page lists them.
        _ => "https://cli.github.com".into(),
    }
}

// ---- where a clone goes -----------------------------------------------------------------------

/// What is at a candidate destination.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum DirState {
    Missing,
    /// A git repository, with its origin normalized (None: no origin, or not on GitHub).
    Git(Option<String>),
    /// A file, or a folder that is not a git repository.
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Destination {
    pub path: PathBuf,
    /// The folder exists and is a clone of the same repository: add it, do not clone.
    pub already_cloned: bool,
}

/// `<parent>/<name>`; when that is taken by something else, `<name>-2`, `-3`, ... A folder with
/// the same origin (`want`, normalized) is the repository already cloned.
pub(crate) fn choose_destination(
    parent: &Path,
    name: &str,
    want: &str,
    inspect: &dyn Fn(&Path) -> DirState,
) -> Destination {
    let mut n = 1;
    loop {
        let leaf = if n == 1 {
            name.to_string()
        } else {
            format!("{name}-{n}")
        };
        let path = parent.join(leaf);
        match inspect(&path) {
            DirState::Missing => {
                return Destination {
                    path,
                    already_cloned: false,
                }
            }
            DirState::Git(Some(origin)) if origin == want => {
                return Destination {
                    path,
                    already_cloned: true,
                }
            }
            // a hard stop against a folder that answers "taken" forever
            _ if n >= 1000 => {
                return Destination {
                    path,
                    already_cloned: false,
                }
            }
            _ => n += 1,
        }
    }
}

// ---- why a clone failed -----------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CloneErrorKind {
    Auth,
    Network,
    Other,
}

/// The kind of failure and the line of git's stderr that says it.
pub(crate) fn classify_clone_error(stderr: &str) -> (CloneErrorKind, String) {
    let lower = stderr.to_ascii_lowercase();
    const AUTH: &[&str] = &[
        "authentication failed",
        "could not read username",
        "could not read password",
        "terminal prompts disabled",
        "repository not found",
        "permission denied (publickey)",
        "returned error: 401",
        "returned error: 403",
    ];
    const NETWORK: &[&str] = &[
        "could not resolve host",
        "failed to connect",
        "couldn't connect",
        "connection timed out",
        "operation timed out",
        "network is unreachable",
        "connection refused",
        "connection reset",
        "early eof",
    ];
    let kind = if AUTH.iter().any(|m| lower.contains(m)) {
        CloneErrorKind::Auth
    } else if NETWORK.iter().any(|m| lower.contains(m)) {
        CloneErrorKind::Network
    } else {
        CloneErrorKind::Other
    };
    let lines: Vec<&str> = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let line = lines
        .iter()
        .rev()
        .find(|l| l.starts_with("fatal:") || l.starts_with("error:"))
        .or(lines.last())
        .copied()
        .unwrap_or("git clone failed");
    (kind, line.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Case {
        input: String,
        kind: String,
        slug: Option<String>,
    }
    #[derive(Deserialize)]
    struct Cases {
        cases: Vec<Case>,
    }

    #[test]
    fn the_field_means_what_the_shared_table_says() {
        let body = include_str!("../../../src/lib/__tests__/github-field-cases.json");
        let cases: Cases = serde_json::from_str(body).unwrap();
        assert!(cases.cases.len() > 30);
        for c in cases.cases {
            let got = classify_field(&c.input);
            let (kind, slug) = match &got {
                FieldKind::Empty => ("empty", None),
                FieldKind::Path(_) => ("path", None),
                FieldKind::Repo { owner, name } => ("repo", Some(format!("{owner}/{name}"))),
                FieldKind::Filter => ("filter", None),
            };
            assert_eq!(kind, c.kind, "input {:?} -> {got:?}", c.input);
            assert_eq!(slug, c.slug, "input {:?}", c.input);
        }
    }

    #[test]
    fn a_path_is_kept_trimmed() {
        assert_eq!(
            classify_field("  ~/Projects/alpha \n"),
            FieldKind::Path("~/Projects/alpha".into())
        );
    }

    #[test]
    fn every_remote_form_normalizes_to_lowercase_owner_name() {
        for r in [
            "https://github.com/Acme/Alpha-CLI.git",
            "https://github.com/acme/alpha-cli",
            "http://www.github.com/acme/alpha-cli/",
            "git@github.com:acme/alpha-cli.git",
            "git@github.com:Acme/alpha-cli",
            "ssh://git@github.com/acme/alpha-cli.git",
            "ssh://git@github.com:22/acme/alpha-cli",
            "https://x-access-token:abc@github.com/acme/alpha-cli.git",
            "https://github.com/acme/alpha-cli/tree/main",
            "  https://github.com/acme/alpha-cli.git\n",
        ] {
            assert_eq!(normalize_origin(r).as_deref(), Some("acme/alpha-cli"), "{r}");
        }
    }

    #[test]
    fn another_host_or_a_path_is_not_an_origin_we_match() {
        for r in [
            "https://gitlab.com/acme/alpha-cli.git",
            "git@bitbucket.org:acme/alpha-cli.git",
            "/srv/mirrors/alpha-cli.git",
            "acme/alpha-cli",
            "",
        ] {
            assert_eq!(normalize_origin(r), None, "{r}");
        }
    }

    #[test]
    fn receiving_objects_gives_phase_percent_size_and_speed() {
        assert_eq!(
            parse_progress_line("Receiving objects:  64% (640/1000), 12.40 MiB | 3.10 MiB/s"),
            Some(GitProgress {
                phase: "Receiving objects".into(),
                percent: Some(64),
                size: Some("12.40 MiB".into()),
                speed: Some("3.10 MiB/s".into()),
            })
        );
    }

    #[test]
    fn the_done_line_and_remote_lines_parse_too() {
        assert_eq!(
            parse_progress_line("Receiving objects: 100% (1000/1000), 19.20 MiB | 4.00 MiB/s, done."),
            Some(GitProgress {
                phase: "Receiving objects".into(),
                percent: Some(100),
                size: Some("19.20 MiB".into()),
                speed: Some("4.00 MiB/s".into()),
            })
        );
        assert_eq!(
            parse_progress_line("Resolving deltas:  50% (10/20)"),
            Some(GitProgress {
                phase: "Resolving deltas".into(),
                percent: Some(50),
                size: None,
                speed: None,
            })
        );
        assert_eq!(
            parse_progress_line("remote: Compressing objects: 100% (20/20), done."),
            Some(GitProgress {
                phase: "Compressing objects".into(),
                percent: Some(100),
                size: None,
                speed: None,
            })
        );
        assert_eq!(
            parse_progress_line("remote: Enumerating objects: 1234, done."),
            Some(GitProgress {
                phase: "Enumerating objects".into(),
                percent: None,
                size: None,
                speed: None,
            })
        );
        // the first moments of a big download: a size, no speed yet
        assert_eq!(
            parse_progress_line("Receiving objects:   3% (30/1000), 1.01 MiB"),
            Some(GitProgress {
                phase: "Receiving objects".into(),
                percent: Some(3),
                size: Some("1.01 MiB".into()),
                speed: None,
            })
        );
    }

    #[test]
    fn lines_that_are_not_progress_are_none() {
        for l in [
            "Cloning into 'alpha-cli'...",
            "",
            "fatal: repository 'https://github.com/acme/x.git/' not found",
            "warning: You appear to have cloned an empty repository.",
        ] {
            assert_eq!(parse_progress_line(l), None, "{l}");
        }
    }

    #[test]
    fn carriage_returns_and_newlines_both_end_a_report() {
        assert_eq!(
            split_progress_chunks("Receiving objects:   1% (1/100)\rReceiving objects:   2% (2/100)\r\nResolving deltas: 0% (0/5)\n"),
            vec!["Receiving objects:   1% (1/100)", "Receiving objects:   2% (2/100)", "Resolving deltas: 0% (0/5)"]
        );
    }

    #[test]
    fn the_one_time_code_is_read_from_gh_output() {
        assert_eq!(
            parse_one_time_code("! First copy your one-time code: 8F3C-21AB").as_deref(),
            Some("8F3C-21AB")
        );
        assert_eq!(
            parse_one_time_code("! First copy your one-time code: 8f3c-21ab\r").as_deref(),
            Some("8F3C-21AB")
        );
        assert_eq!(
            parse_one_time_code("Press Enter to open github.com in your browser..."),
            None
        );
        assert_eq!(parse_one_time_code("one-time code: nope"), None);
        // bolded, as gh prints it to a terminal
        assert_eq!(
            parse_one_time_code(
                "\u{1b}[0;33m!\u{1b}[0m First copy your one-time code: \u{1b}[1m8F3C-21AB\u{1b}[0m"
            )
            .as_deref(),
            Some("8F3C-21AB")
        );
    }

    #[test]
    fn the_device_page_is_read_from_gh_output() {
        // gh 2.92, stdio piped (measured 2026-10-13)
        assert_eq!(
            parse_device_url(
                "Open this URL to continue in your web browser: https://github.com/login/device"
            )
            .as_deref(),
            Some("https://github.com/login/device")
        );
        assert_eq!(
            parse_device_url(
                "Open this URL to continue in your web browser: https://github.com/login/device\r"
            )
            .as_deref(),
            Some("https://github.com/login/device")
        );
        // only a github.com page is ever opened
        assert_eq!(
            parse_device_url("Open this URL: https://evil.example/login/device"),
            None
        );
        assert_eq!(
            parse_device_url("! First copy your one-time code: 8F3C-21AB"),
            None
        );
    }

    #[test]
    fn the_login_is_read_from_both_gh_status_formats() {
        let new = "github.com\n  \u{2713} Logged in to github.com account mock-user (keyring)\n  - Active account: true\n";
        assert_eq!(parse_gh_login(new).as_deref(), Some("mock-user"));
        let old = "github.com\n  \u{2713} Logged in to github.com as mock-user (oauth_token)\n";
        assert_eq!(parse_gh_login(old).as_deref(), Some("mock-user"));
        assert_eq!(parse_gh_login("You are not logged into any GitHub hosts."), None);
    }

    fn repo(n: &str, pushed: &str) -> GhRepo {
        GhRepo {
            name_with_owner: n.into(),
            description: None,
            is_private: false,
            pushed_at: Some(pushed.into()),
            url: None,
        }
    }

    #[test]
    fn repositories_merge_once_newest_push_first() {
        let user = vec![
            repo("mock-user/dotfiles", "2026-09-01T10:00:00Z"),
            repo("acme/alpha-cli", "2026-10-13T08:00:00Z"),
        ];
        let acme = vec![
            repo("acme/alpha-cli", "2026-10-13T08:00:00Z"),
            repo("acme/beta-web", "2026-10-12T08:00:00Z"),
        ];
        let mut no_push = repo("acme/empty", "");
        no_push.pushed_at = None;
        let merged = merge_repos(vec![user, acme, vec![no_push]]);
        let names: Vec<_> = merged.iter().map(|r| r.name_with_owner.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "acme/alpha-cli",
                "acme/beta-web",
                "mock-user/dotfiles",
                "acme/empty"
            ]
        );
    }

    #[test]
    fn gh_json_parses_into_repositories() {
        let body = r#"[{"nameWithOwner":"acme/alpha-cli","description":"Command-line tools","isPrivate":true,"pushedAt":"2026-10-13T08:00:00Z","url":"https://github.com/acme/alpha-cli"},{"nameWithOwner":"acme/beta-web","description":"","isPrivate":false,"pushedAt":"2026-10-12T08:00:00Z","url":"https://github.com/acme/beta-web"}]"#;
        let list: Vec<GhRepo> = serde_json::from_str(body).unwrap();
        assert_eq!(list.len(), 2);
        assert!(list[0].is_private);
        let out = serde_json::to_string(&list[0]).unwrap();
        assert!(out.contains("\"nameWithOwner\":\"acme/alpha-cli\""), "{out}");
    }

    #[test]
    fn the_install_hint_follows_the_os() {
        assert_eq!(install_hint("macos"), "brew install gh");
        assert_eq!(install_hint("windows"), "winget install GitHub.cli");
        assert!(install_hint("linux").contains("cli.github.com"));
    }

    fn fs(entries: &'static [(&'static str, DirState)]) -> impl Fn(&Path) -> DirState {
        move |p: &Path| {
            let leaf = p.file_name().unwrap().to_str().unwrap();
            entries
                .iter()
                .find(|(n, _)| *n == leaf)
                .map(|(_, s)| s.clone())
                .unwrap_or(DirState::Missing)
        }
    }

    #[test]
    fn a_free_name_is_used_as_is() {
        let d = choose_destination(Path::new("/p"), "alpha-cli", "acme/alpha-cli", &fs(&[]));
        assert_eq!(
            d,
            Destination {
                path: PathBuf::from("/p/alpha-cli"),
                already_cloned: false
            }
        );
    }

    #[test]
    fn the_same_origin_is_already_cloned() {
        let inspect = |p: &Path| {
            if p.ends_with("alpha-cli") {
                DirState::Git(Some("acme/alpha-cli".into()))
            } else {
                DirState::Missing
            }
        };
        let d = choose_destination(Path::new("/p"), "alpha-cli", "acme/alpha-cli", &inspect);
        assert_eq!(
            d,
            Destination {
                path: PathBuf::from("/p/alpha-cli"),
                already_cloned: true
            }
        );
    }

    #[test]
    fn another_origin_or_a_plain_folder_moves_the_clone_to_a_numbered_name() {
        let inspect = |p: &Path| match p.file_name().unwrap().to_str().unwrap() {
            "alpha-cli" => DirState::Git(Some("someone/alpha-cli".into())),
            "alpha-cli-2" => DirState::Other,
            "alpha-cli-3" => DirState::Git(None),
            _ => DirState::Missing,
        };
        let d = choose_destination(Path::new("/p"), "alpha-cli", "acme/alpha-cli", &inspect);
        assert_eq!(
            d,
            Destination {
                path: PathBuf::from("/p/alpha-cli-4"),
                already_cloned: false
            }
        );
    }

    #[test]
    fn a_numbered_folder_with_the_same_origin_is_that_clone() {
        let inspect = |p: &Path| match p.file_name().unwrap().to_str().unwrap() {
            "alpha-cli" => DirState::Other,
            "alpha-cli-2" => DirState::Git(Some("acme/alpha-cli".into())),
            _ => DirState::Missing,
        };
        let d = choose_destination(Path::new("/p"), "alpha-cli", "acme/alpha-cli", &inspect);
        assert_eq!(
            d,
            Destination {
                path: PathBuf::from("/p/alpha-cli-2"),
                already_cloned: true
            }
        );
    }

    #[test]
    fn clone_failures_are_sorted_into_auth_network_and_other() {
        let auth = "Cloning into 'x'...\nfatal: could not read Username for 'https://github.com': terminal prompts disabled\n";
        assert_eq!(classify_clone_error(auth).0, CloneErrorKind::Auth);
        let missing = "Cloning into 'x'...\nremote: Repository not found.\nfatal: repository 'https://github.com/acme/x.git/' not found\n";
        assert_eq!(classify_clone_error(missing).0, CloneErrorKind::Auth);
        let failed = "fatal: Authentication failed for 'https://github.com/acme/x.git/'";
        assert_eq!(classify_clone_error(failed).0, CloneErrorKind::Auth);
        let net = "Cloning into 'x'...\nfatal: unable to access 'https://github.com/acme/x.git/': Could not resolve host: github.com\n";
        let (k, msg) = classify_clone_error(net);
        assert_eq!(k, CloneErrorKind::Network);
        assert!(msg.contains("Could not resolve host"), "{msg}");
        let timeout = "fatal: unable to access 'https://github.com/acme/x.git/': Failed to connect to github.com port 443 after 75000 ms: Couldn't connect to server";
        assert_eq!(classify_clone_error(timeout).0, CloneErrorKind::Network);
        let other = "Cloning into 'x'...\nfatal: destination path 'x' already exists and is not an empty directory.\n";
        let (k, msg) = classify_clone_error(other);
        assert_eq!(k, CloneErrorKind::Other);
        assert_eq!(
            msg,
            "fatal: destination path 'x' already exists and is not an empty directory."
        );
    }
}
