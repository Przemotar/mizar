// B144: the commands' cores against temporary folders, a real local git repository, and fake
// gh / git scripts. Nothing here reads or changes the machine's own GitHub sign-in.

use super::*;
use std::path::{Path, PathBuf};
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant};

struct Tmp(PathBuf);

impl Tmp {
    fn new(tag: &str) -> Tmp {
        let p = std::env::temp_dir().join(format!("lc-b144-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn gh_and_git_are_looked_for_where_a_gui_app_cannot_see_them() {
    let home = Path::new("/mock");
    let mac = tool_candidates("gh", false, Some(home), None, None);
    assert_eq!(
        mac,
        vec![
            PathBuf::from("/mock/.local/bin/gh"),
            PathBuf::from("/opt/homebrew/bin/gh"),
            PathBuf::from("/usr/local/bin/gh"),
            PathBuf::from("/usr/bin/gh"),
        ]
    );
    let pf = Path::new("C:\\Program Files");
    let lad = Path::new("C:\\Users\\mock-user\\AppData\\Local");
    let win = tool_candidates("gh", true, None, Some(pf), Some(lad));
    assert_eq!(win.len(), 2);
    assert!(win[0].ends_with("gh.exe"), "{win:?}");
    assert!(win[0].starts_with(pf), "{win:?}");
    let git = tool_candidates("git", true, None, Some(pf), None);
    assert!(git[0].ends_with("git.exe"), "{git:?}");
    assert!(tool_candidates("other", true, None, Some(pf), None).is_empty());
}

#[test]
fn no_gh_is_the_missing_state_with_the_install_command() {
    match gh_state_at(None) {
        GhState::Missing { install } => assert!(!install.is_empty()),
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_gh_that_cannot_start_is_missing_too() {
    let t = Tmp::new("nogh");
    assert!(matches!(
        gh_state_at(Some(&t.path().join("gh"))),
        GhState::Missing { .. }
    ));
}

/// A fake that hangs until it is killed. `exec`: for a plain last command the sh of Git for Windows
/// forks, and the forked sh exits once it has started sleep, which cuts sleep off the Windows process
/// tree that `taskkill /T` walks (B198). Real gh and git are native and keep their tree.
const HANG: &str = "exec sleep 30";

/// A fake gh: a shell script that answers by its first two arguments.
#[cfg(unix)]
fn fake_tool(dir: &Path, name: &str, body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join(name);
    std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    p
}

/// B198: the same fake on Windows. The body runs in the `sh` that ships with Git for Windows (git
/// is required by these tests anyway), behind a `<name>.cmd` the code under test spawns like any
/// tool: Rust runs a `.cmd` through cmd.exe, so a cancel kills a real tree (cmd, sh, sleep).
#[cfg(windows)]
fn fake_tool(dir: &Path, name: &str, body: &str) -> PathBuf {
    let fwd = |p: &Path| p.to_string_lossy().replace('\\', "/");
    let script = dir.join(format!("{name}.sh"));
    // sh started from a Windows process has no /usr/bin on its PATH (sleep, mkdir, dirname)
    std::fs::write(&script, format!("export PATH=\"/usr/bin:$PATH\"\n{body}\n")).unwrap();
    let p = dir.join(format!("{name}.cmd"));
    let wrapper = format!(
        "@\"{}\" \"{}\" %*\r\n@exit /b %errorlevel%\r\n",
        fwd(&git_sh()),
        fwd(&script)
    );
    std::fs::write(&p, wrapper).unwrap();
    p
}

/// Git for Windows' own sh, found from the git these tests already use.
#[cfg(windows)]
fn git_sh() -> PathBuf {
    let git = git();
    git.ancestors()
        .flat_map(|d| {
            [
                d.join("usr").join("bin").join("sh.exe"),
                d.join("bin").join("sh.exe"),
            ]
        })
        .find(|p| p.is_file())
        .unwrap_or_else(|| panic!("no sh.exe of Git for Windows near {}", git.display()))
}

#[test]
fn signed_in_reads_the_login_from_gh_auth_status() {
    let t = Tmp::new("in");
    let gh = fake_tool(
        t.path(),
        "gh",
        r#"case "$1 $2" in
"auth status") echo "github.com" ; echo "  Logged in to github.com account mock-user (keyring)" >&2 ; exit 0 ;;
*) exit 9 ;;
esac"#,
    );
    assert_eq!(
        gh_state_at(Some(&gh)),
        GhState::SignedIn {
            login: Some("mock-user".into())
        }
    );
}

#[test]
fn signed_in_without_a_login_line_asks_the_api() {
    let t = Tmp::new("api");
    let gh = fake_tool(
        t.path(),
        "gh",
        r#"case "$1 $2" in
"auth status") echo "github.com: token ok" ; exit 0 ;;
"api user") echo "mock-user" ;;
*) exit 9 ;;
esac"#,
    );
    assert_eq!(
        gh_state_at(Some(&gh)),
        GhState::SignedIn {
            login: Some("mock-user".into())
        }
    );
}

#[test]
fn a_failing_auth_status_is_signed_out() {
    let t = Tmp::new("out");
    let gh = fake_tool(
        t.path(),
        "gh",
        r#"echo "You are not logged into any GitHub hosts." >&2 ; exit 1"#,
    );
    assert_eq!(gh_state_at(Some(&gh)), GhState::SignedOut);
}

const FAKE_LIST: &str = r#"case "$1 $2" in
"api user/orgs") printf 'acme\ngamma-labs\n' ;;
"repo list")
  case "$3" in
  acme) echo '[{"nameWithOwner":"acme/alpha-cli","description":"Command-line tools for alpha","isPrivate":true,"pushedAt":"2026-10-13T08:00:00Z","url":"https://github.com/acme/alpha-cli"},{"nameWithOwner":"acme/beta-web","description":"The beta website","isPrivate":false,"pushedAt":"2026-10-12T08:00:00Z","url":"https://github.com/acme/beta-web"}]' ;;
  gamma-labs) echo "HTTP 403: Resource protected by organization SAML enforcement" >&2 ; exit 1 ;;
  --limit) echo '[{"nameWithOwner":"mock-user/dotfiles","description":"","isPrivate":true,"pushedAt":"2026-09-01T08:00:00Z","url":"https://github.com/mock-user/dotfiles"},{"nameWithOwner":"acme/alpha-cli","description":"Command-line tools for alpha","isPrivate":true,"pushedAt":"2026-10-13T08:00:00Z","url":"https://github.com/acme/alpha-cli"}]' ;;
  esac ;;
*) exit 9 ;;
esac"#;

#[test]
fn the_list_merges_the_user_and_the_orgs_and_skips_an_org_that_refuses() {
    let t = Tmp::new("repos");
    let gh = fake_tool(t.path(), "gh", FAKE_LIST);
    let repos = gh_repos_at(&gh).unwrap();
    let names: Vec<_> = repos.iter().map(|r| r.name_with_owner.as_str()).collect();
    assert_eq!(
        names,
        vec!["acme/alpha-cli", "acme/beta-web", "mock-user/dotfiles"]
    );
    assert!(repos[0].is_private);
}

#[test]
fn the_users_own_list_failing_is_an_error() {
    let t = Tmp::new("repos-fail");
    let gh = fake_tool(
        t.path(),
        "gh",
        r#"case "$1 $2" in
"api user/orgs") exit 0 ;;
*) echo "error connecting to api.github.com" >&2 ; exit 1 ;;
esac"#,
    );
    let e = gh_repos_at(&gh).unwrap_err();
    assert!(e.contains("error connecting"), "{e}");
}

/// What gh 2.92 prints to a pipe (measured 2026-10-13 with a throwaway GH_CONFIG_DIR, killed before
/// any approval): no "Press Enter", it never reads stdin and never opens a browser itself.
const GH_NONINTERACTIVE_LOGIN: &str = r#"echo "" >&2
echo "! First copy your one-time code: 8F3C-21AB" >&2
echo "Open this URL to continue in your web browser: https://github.com/login/device" >&2"#;

fn fake_login(after: &str) -> String {
    format!(
        r#"here=$(dirname "$0")
case "$1 $2" in
"auth login")
  echo "$*" > "$here/login-args"
{GH_NONINTERACTIVE_LOGIN}
{after} ;;
"auth setup-git") echo "$*" > "$here/setup-git-ran" ;;
*) exit 9 ;;
esac"#
    )
}

#[test]
fn sign_in_hands_over_the_code_and_the_page_then_sets_up_git() {
    let t = Tmp::new("login");
    let gh = fake_tool(
        t.path(),
        "gh",
        &fake_login("  sleep 1\n  echo \"Authentication complete.\" >&2\n  exit 0"),
    );
    let events = StdMutex::new(Vec::new());
    run_login(&gh, &Ctl::default(), &|e| events.lock().unwrap().push(e)).unwrap();
    assert_eq!(
        *events.lock().unwrap(),
        vec![
            LoginEvent::Code {
                code: "8F3C-21AB".into(),
                url: "https://github.com/login/device".into(),
            },
            LoginEvent::SettingUpGit
        ]
    );
    let args = std::fs::read_to_string(t.path().join("login-args")).unwrap();
    assert!(
        args.contains("--hostname github.com --git-protocol https --web"),
        "{args}"
    );
    assert!(t.path().join("setup-git-ran").exists());
}

#[test]
fn a_failed_sign_in_says_why() {
    let t = Tmp::new("login-fail");
    let gh = fake_tool(
        t.path(),
        "gh",
        &fake_login("  echo \"error: the device code has expired\" >&2\n  exit 1"),
    );
    let e = run_login(&gh, &Ctl::default(), &|_| {}).unwrap_err();
    assert_eq!(e, "error: the device code has expired");
}

#[test]
fn a_sign_in_can_be_cancelled_while_it_waits() {
    let t = Tmp::new("login-cancel");
    let gh = fake_tool(t.path(), "gh", &fake_login(&format!("  {HANG}")));
    let ctl = Arc::new(Ctl::default());
    let c2 = ctl.clone();
    let e = run_login(&gh, &ctl, &move |e| {
        if matches!(e, LoginEvent::Code { .. }) {
            let c3 = c2.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                c3.cancel();
            });
        }
    })
    .unwrap_err();
    // the cancel's own answer: a sign-in waited out would end with gh's exit, not this (B681: a
    // wall-clock bound here measured the machine's load, not the cancel)
    assert_eq!(e, "Sign-in cancelled.");
}

// ---- git, for real, on local folders ----

fn git() -> PathBuf {
    resolve_tool("git").expect("git on this machine")
}

fn sh_git(dir: &Path, args: &[&str]) {
    let st = std::process::Command::new(git())
        .arg("-C")
        .arg(dir)
        .args([
            "-c",
            "user.name=mock-user",
            "-c",
            "user.email=mock-user@example.com",
            "-c",
            "init.defaultBranch=main",
        ])
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(st.success(), "git {args:?}");
}

fn repo_with_origin(dir: &Path, origin: Option<&str>) {
    std::fs::create_dir_all(dir).unwrap();
    sh_git(dir, &["init", "-q"]);
    if let Some(o) = origin {
        sh_git(dir, &["remote", "add", "origin", o]);
    }
}

fn source_repo(t: &Tmp) -> PathBuf {
    let src = t.path().join("source");
    repo_with_origin(&src, None);
    std::fs::write(src.join("README.md"), "alpha\n").unwrap();
    sh_git(&src, &["add", "README.md"]);
    sh_git(&src, &["commit", "-q", "-m", "first"]);
    src
}

fn file_url(p: &Path) -> String {
    format!("file://{}", p.display())
}

#[test]
fn a_clone_lands_in_the_destination() {
    let t = Tmp::new("clone");
    let src = source_repo(&t);
    let dest = t.path().join("projects").join("alpha-cli");
    let out = run_clone(&git(), &file_url(&src), &dest, &[], &Ctl::default(), &|_| {});
    assert_eq!(
        out,
        CloneOutcome::Done {
            path: dest.to_string_lossy().into_owned(),
            name: "alpha-cli".into()
        }
    );
    assert!(dest.join("README.md").is_file());
}

#[test]
fn a_failed_clone_leaves_no_folder_and_says_why() {
    let t = Tmp::new("clone-fail");
    let dest = t.path().join("alpha-cli");
    let out = run_clone(
        &git(),
        &file_url(&t.path().join("nothing-here")),
        &dest,
        &[],
        &Ctl::default(),
        &|_| {},
    );
    match out {
        CloneOutcome::Failed { reason, message } => {
            assert_eq!(reason, CloneErrorKind::Other);
            assert!(message.starts_with("fatal:"), "{message}");
        }
        other => panic!("{other:?}"),
    }
    assert!(!dest.exists());
}

#[test]
fn a_folder_that_exists_is_never_cloned_into_or_removed() {
    let t = Tmp::new("clone-exists");
    let src = source_repo(&t);
    let dest = t.path().join("alpha-cli");
    std::fs::create_dir_all(&dest).unwrap();
    std::fs::write(dest.join("mine.txt"), "keep").unwrap();
    let out = run_clone(&git(), &file_url(&src), &dest, &[], &Ctl::default(), &|_| {});
    assert!(matches!(out, CloneOutcome::Failed { .. }), "{out:?}");
    assert!(dest.join("mine.txt").is_file());
}

#[test]
fn cancel_kills_the_clone_and_removes_the_half_made_folder() {
    let t = Tmp::new("clone-cancel");
    // args: clone --progress -- <url> <dest>
    let fake_git = fake_tool(
        t.path(),
        "git",
        &format!(
            r#"mkdir -p "$5/.git"
printf 'Receiving objects:  10%% (1/10), 1.00 MiB | 2.00 MiB/s\r' >&2
{HANG}"#
        ),
    );
    let dest = t.path().join("projects").join("alpha-cli");
    let ctl = Arc::new(Ctl::default());
    let c2 = ctl.clone();
    let seen = StdMutex::new(Vec::new());
    let started = Instant::now();
    let out = run_clone(
        &fake_git,
        "https://github.com/acme/alpha-cli.git",
        &dest,
        &[],
        &ctl,
        &|p| {
            seen.lock().unwrap().push(p.clone());
            let c3 = c2.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                c3.cancel();
            });
        },
    );
    assert_eq!(out, CloneOutcome::Cancelled);
    assert!(!dest.exists(), "the half-made folder is gone");
    assert!(dest.parent().unwrap().exists(), "its parent stays");
    assert!(
        started.elapsed() < Duration::from_secs(30),
        "the whole group died"
    );
    let seen = seen.lock().unwrap();
    assert_eq!(seen[0].phase, "Receiving objects");
    assert_eq!(seen[0].percent, Some(10));
}

#[test]
fn gh_helper_is_quoted_for_the_shell_git_runs_it_in() {
    assert_eq!(
        gh_credential_config(Path::new("/opt/homebrew/bin/gh")),
        vec![
            "-c".to_string(),
            "credential.https://github.com.helper=".to_string(),
            "-c".to_string(),
            "credential.https://github.com.helper=!'/opt/homebrew/bin/gh' auth git-credential".to_string(),
        ]
    );
    let odd = gh_credential_config(Path::new("/opt/mock user/it's/gh"));
    assert_eq!(
        odd[3],
        "credential.https://github.com.helper=!'/opt/mock user/it'\\''s/gh' auth git-credential"
    );
}

#[test]
fn a_signed_in_gh_lends_its_helper_to_this_one_clone() {
    let t = Tmp::new("clone-helper");
    let here = t.path().display().to_string();
    let fake_git = fake_tool(
        t.path(),
        "git",
        &format!(
            r#"for a in "$@"; do printf '%s\n' "$a"; done > "{here}/git-args"
exit 1"#
        ),
    );
    let dest = t.path().join("p").join("alpha-cli");
    let cfg = gh_credential_config(Path::new("/opt/homebrew/bin/gh"));
    let _ = run_clone(
        &fake_git,
        "https://github.com/acme/alpha-cli.git",
        &dest,
        &cfg,
        &Ctl::default(),
        &|_| {},
    );
    let args: Vec<String> = std::fs::read_to_string(t.path().join("git-args"))
        .unwrap()
        .lines()
        .map(String::from)
        .collect();
    assert_eq!(&args[..4], &cfg[..], "{args:?}");
    assert_eq!(args[4], "clone");
    // nothing was written to any gitconfig: the helper rides on this one command line
    assert!(!args.iter().any(|a| a == "--global"));
}

/// B178: git on a machine set to another language printed "Receiving objects" translated, the
/// parser dropped every line, and the dialog sat on the server's last English line. The fake git
/// translates its phase unless the launcher asked for the C locale.
#[test]
fn progress_arrives_under_a_translated_git() {
    let t = Tmp::new("clone-locale");
    let fake_git = fake_tool(
        t.path(),
        "git",
        r#"if [ "$LC_ALL" = "C" ]; then phase="Receiving objects"; else phase="Pobieranie obiekt\303\263w"; fi
printf "$phase:  45%% (450/1000), 12.40 MiB | 3.10 MiB/s\r" >&2
exit 1"#,
    );
    let seen = StdMutex::new(Vec::new());
    let _ = run_clone(
        &fake_git,
        "https://github.com/acme/alpha-cli.git",
        &t.path().join("alpha-cli"),
        &[],
        &Ctl::default(),
        &|p| seen.lock().unwrap().push(p),
    );
    let seen = seen.into_inner().unwrap();
    assert_eq!(seen.len(), 1, "{seen:?}");
    assert_eq!(seen[0].phase, "Receiving objects");
    assert_eq!(seen[0].percent, Some(45));
}

#[test]
fn a_cancel_before_the_clone_registers_is_kept_for_it() {
    let id = format!("early-{}", uuid::Uuid::new_v4());
    assert!(!cancel_clone(&id), "not running yet");
    let ctl = register(&id).unwrap();
    assert!(ctl.is_cancelled(), "the early cancel reached the clone");
    unregister(&id);
    // and the clone itself then stops before it creates anything
    let t = Tmp::new("early");
    let dest = t.path().join("alpha-cli");
    assert_eq!(
        run_clone(
            &git(),
            "https://github.com/acme/alpha-cli.git",
            &dest,
            &[],
            &ctl,
            &|_| {}
        ),
        CloneOutcome::Cancelled
    );
    assert!(!dest.exists());
    // a later clone with another id is not touched
    let other = format!("later-{}", uuid::Uuid::new_v4());
    let c2 = register(&other).unwrap();
    assert!(!c2.is_cancelled());
    assert!(cancel_clone(&other));
    assert!(c2.is_cancelled());
    unregister(&other);
}

#[test]
fn an_empty_folder_already_there_is_neither_cloned_into_nor_removed() {
    let t = Tmp::new("clone-empty-exists");
    let src = source_repo(&t);
    let dest = t.path().join("alpha-cli");
    std::fs::create_dir_all(&dest).unwrap();
    let out = run_clone(&git(), &file_url(&src), &dest, &[], &Ctl::default(), &|_| {});
    match out {
        CloneOutcome::Failed { message, .. } => assert!(message.ends_with("already exists."), "{message}"),
        other => panic!("{other:?}"),
    }
    assert!(dest.is_dir(), "a folder this clone did not make stays");
}

#[test]
fn the_xcode_shim_is_only_a_mac_usr_bin_thing() {
    assert!(is_xcode_shim(Path::new("/usr/bin/git"), true));
    assert!(!is_xcode_shim(Path::new("/opt/homebrew/bin/git"), true));
    assert!(!is_xcode_shim(Path::new("/usr/bin/git"), false));
}

#[test]
fn a_query_that_hangs_is_stopped_at_its_time() {
    let t = Tmp::new("hang");
    let gh = fake_tool(t.path(), "gh", HANG);
    let tracker = StdMutex::new(Vec::new());
    let r = run_text_tracked(
        std::process::Command::new(&gh),
        Duration::from_millis(300),
        &tracker,
    );
    // Stopped is the time limit's own answer: a query waited out ends with the fake's exit instead
    // (B681: a 25 s wall-clock bound failed twice under load - it measured the machine, not the stop)
    assert!(matches!(r, Err(RunError::Stopped(_))), "{r:?}");
    assert!(tracker.lock().unwrap().is_empty());
}

#[test]
fn closing_the_dialog_stops_its_queries() {
    let t = Tmp::new("stop");
    let gh = fake_tool(t.path(), "gh", HANG);
    let tracker = Arc::new(StdMutex::new(Vec::new()));
    let tr = tracker.clone();
    let stopper = std::thread::spawn(move || {
        // Up to 10 s for the wrapper (cmd -> Git's sh) to start on a slow machine (see above).
        for _ in 0..500 {
            if !tr.lock().unwrap().is_empty() {
                return stop_all(&tr);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        0
    });
    let started = Instant::now();
    let r = run_text_tracked(std::process::Command::new(&gh), Duration::from_secs(60), &tracker);
    assert_eq!(stopper.join().unwrap(), 1);
    assert!(matches!(r, Err(RunError::Stopped(_))), "{r:?}");
    assert!(started.elapsed() < Duration::from_secs(30));
}

#[test]
fn a_big_answer_does_not_deadlock_the_pipe() {
    let t = Tmp::new("big");
    // ~200 KB on stdout, more than a pipe holds
    let gh = fake_tool(t.path(), "gh", "i=0; while [ $i -lt 4000 ]; do echo 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'; i=$((i+1)); done");
    let tracker = StdMutex::new(Vec::new());
    let (ok, out, _) =
        run_text_tracked(std::process::Command::new(&gh), Duration::from_secs(30), &tracker).unwrap();
    assert!(ok);
    assert!(out.len() > 190_000);
}

#[test]
fn the_plan_finds_the_same_origin_and_numbers_around_another() {
    let t = Tmp::new("plan");
    let parent = t.path();
    let g = git();
    assert_eq!(
        plan_at(Some(&g), parent, "acme", "alpha-cli"),
        Destination {
            path: parent.join("alpha-cli"),
            already_cloned: false
        }
    );
    repo_with_origin(
        &parent.join("alpha-cli"),
        Some("git@github.com:acme/alpha-cli.git"),
    );
    assert_eq!(
        plan_at(Some(&g), parent, "acme", "alpha-cli"),
        Destination {
            path: parent.join("alpha-cli"),
            already_cloned: true
        }
    );
    assert_eq!(
        plan_at(Some(&g), parent, "someone", "alpha-cli"),
        Destination {
            path: parent.join("alpha-cli-2"),
            already_cloned: false
        }
    );
}

#[test]
fn local_clones_lists_root_folders_that_are_not_projects_with_their_origins() {
    let t = Tmp::new("local");
    let root = t.path().join("projects");
    let beta = root.join("beta");
    repo_with_origin(&beta, Some("https://github.com/acme/beta-web.git"));
    repo_with_origin(
        &root.join("gamma-sync"),
        Some("git@github.com:gamma-labs/gamma-sync.git"),
    );
    std::fs::create_dir_all(root.join("theta")).unwrap();
    std::fs::write(root.join("theta").join("CLAUDE.md"), "# theta\n").unwrap();
    std::fs::create_dir_all(root.join("plain")).unwrap();
    repo_with_origin(&root.join(".hidden"), None);
    std::fs::write(root.join("notes.txt"), "x").unwrap();

    let projects = vec![("beta".to_string(), "beta".to_string(), beta.clone())];
    let other_root = t.path().join("missing-root");
    let lc = local_clones_at(
        Some(&git()),
        &projects,
        &[root.clone(), root.clone(), other_root],
        Some(&root),
    );
    assert_eq!(lc.clone_root, Some(root.to_string_lossy().into_owned()));
    assert_eq!(lc.projects.len(), 1);
    assert_eq!(lc.projects[0].origin.as_deref(), Some("acme/beta-web"));
    let folders: Vec<(&str, Option<&str>)> = lc
        .folders
        .iter()
        .map(|f| (f.name.as_str(), f.origin.as_deref()))
        .collect();
    assert_eq!(
        folders,
        vec![("gamma-sync", Some("gamma-labs/gamma-sync")), ("theta", None)]
    );
}

#[test]
fn only_a_github_repository_reaches_git() {
    assert_eq!(
        repo_of("https://github.com/acme/alpha-cli.git").unwrap(),
        ("acme".to_string(), "alpha-cli".to_string())
    );
    assert!(repo_of("--upload-pack=touch /tmp/x").is_err());
    assert!(repo_of("/srv/work/alpha").is_err());
    assert!(repo_of("https://gitlab.com/acme/alpha-cli").is_err());
}

/// B778: the git every launcher call runs is a real one (here: the machine's), never the bare name
/// a Finder start would resolve to the Xcode shim.
#[test]
fn b778_git_program_is_resolved_and_runs() {
    let git = super::git_program();
    if git == "git-not-installed" {
        return; // a Mac without git: the name that cannot spawn is the point
    }
    assert!(std::path::Path::new(git).is_absolute() || cfg!(windows), "{git}");
    let out = std::process::Command::new(git)
        .arg("--version")
        .output()
        .expect("git runs");
    assert!(out.status.success());
}
