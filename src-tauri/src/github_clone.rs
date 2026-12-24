// B144 (owner 2026-10-13, variant B): "Add project" takes a folder, a GitHub URL or owner/name.
// This module lists the signed-in account's repositories through the GitHub CLI (gh), finds the
// clones already on this machine by their git origin, clones with progress and cancel, and runs
// gh's browser sign-in. The pure rules live in `github_clone/parse.rs`.
//
// Every command is async and does its work in `spawn_blocking` (tests/command_threading.rs). Each
// one has a core function that takes the gh / git executable as a path, so the tests run it
// against a fake script in a temporary folder - never the machine's own gh account.

pub(crate) mod parse;

use parse::{
    choose_destination, classify_clone_error, classify_field, install_hint, merge_repos, normalize_origin,
    parse_device_url, parse_gh_login, parse_one_time_code, parse_progress_line, split_progress_chunks,
    strip_ansi, CloneErrorKind, Destination, DirState, FieldKind, GhRepo, GitProgress,
};
use serde::Serialize;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;

// ---- finding gh and git -------------------------------------------------------------------------

/// Where gh / git live when PATH does not say: a Finder-launched app gets `/usr/bin:/bin` only, so
/// a Homebrew gh is invisible to `which` (the same reason `resolve_claude_path` probes by path).
pub(crate) fn tool_candidates(
    name: &str,
    windows: bool,
    home: Option<&Path>,
    program_files: Option<&Path>,
    local_app_data: Option<&Path>,
) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if windows {
        let (dir, exe) = match name {
            "gh" => ("GitHub CLI", "gh.exe"),
            "git" => ("Git\\cmd", "git.exe"),
            _ => return out,
        };
        if let Some(pf) = program_files {
            out.push(pf.join(dir).join(exe));
        }
        if let Some(lad) = local_app_data {
            out.push(lad.join("Programs").join(dir).join(exe));
        }
        return out;
    }
    if let Some(h) = home {
        out.push(h.join(".local").join("bin").join(name));
    }
    out.push(PathBuf::from("/opt/homebrew/bin").join(name));
    out.push(PathBuf::from("/usr/local/bin").join(name));
    out.push(PathBuf::from("/usr/bin").join(name));
    out
}

/// `/usr/bin/git` on a Mac is a shim: without the Command Line Tools, running it pops the "install
/// the developer tools" dialog. Such a path is used only when the tools are there.
pub(crate) fn is_xcode_shim(path: &Path, macos: bool) -> bool {
    macos && path.starts_with("/usr/bin")
}

fn xcode_tools_present() -> bool {
    static PRESENT: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *PRESENT.get_or_init(|| {
        let mut cmd = crate::silent_command("/usr/bin/xcode-select");
        cmd.arg("-p");
        matches!(
            run_text_tracked(cmd, std::time::Duration::from_secs(5), &OTHER_QUERIES),
            Ok((true, _, _))
        )
    })
}

fn usable_tool(p: &Path) -> bool {
    p.is_file() && (!is_xcode_shim(p, cfg!(target_os = "macos")) || xcode_tools_present())
}

/// B778 (Mac code review 2.12): the program every launcher git call runs. `git_command` ran plain
/// `git` from the app's own PATH - /usr/bin/git from Finder, the Xcode shim - so on a Mac without the
/// Command Line Tools each status poll popped "install the developer tools". Resolved once: a real
/// git, or on macOS a name that cannot spawn (the call fails as "git not found" and asks nothing).
pub(crate) fn git_program() -> &'static str {
    static GIT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    GIT.get_or_init(|| match resolve_tool("git") {
        Some(p) => p.to_string_lossy().into_owned(),
        None if cfg!(target_os = "macos") => "git-not-installed".into(),
        None => "git".into(),
    })
}

/// gh / git: on macOS / Linux the login shell's PATH first (Homebrew before /usr/bin - the app's
/// own PATH from Finder is /usr/bin:/bin, where git is the Xcode shim), then the known places.
pub(crate) fn resolve_tool(name: &str) -> Option<PathBuf> {
    #[cfg(not(windows))]
    {
        let inherited = std::env::var("PATH").unwrap_or_default();
        let enriched = crate::path::enrich_path(&inherited, dirs::home_dir().as_deref(), false);
        let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
        if let Ok(p) = which::which_in(name, Some(enriched), cwd) {
            if usable_tool(&p) {
                return Some(p);
            }
        }
    }
    #[cfg(windows)]
    if let Ok(p) = which::which(name) {
        return Some(p);
    }
    let windows = cfg!(windows);
    let pf = std::env::var_os("ProgramFiles").map(PathBuf::from);
    let lad = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    tool_candidates(
        name,
        windows,
        dirs::home_dir().as_deref(),
        pf.as_deref(),
        lad.as_deref(),
    )
    .into_iter()
    .find(|p| usable_tool(p))
}

/// A command for a resolved tool: no console window on Windows, and on macOS / Linux the PATH a
/// login shell has, so git finds gh's credential helper and gh finds git.
fn tool_command(program: &Path) -> Command {
    let mut cmd = crate::silent_command(&program.to_string_lossy());
    #[cfg(not(windows))]
    {
        let inherited = std::env::var("PATH").unwrap_or_default();
        cmd.env(
            "PATH",
            crate::path::enrich_path(&inherited, dirs::home_dir().as_deref(), false),
        );
    }
    cmd.env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_SPINNER_DISABLED", "1")
        .env("NO_COLOR", "1")
        // B178: git translates its progress and errors ("Receiving objects" came back in the
        // user's language), and the progress parser and the error classifier read English
        .env("LC_ALL", "C")
        .env("LANGUAGE", "C");
    cmd
}

/// Why a short query gave no answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RunError {
    /// It could not start (not installed, not executable).
    Spawn(String),
    /// It ran past its time, or the dialog that asked was closed.
    Stopped(String),
}

impl std::fmt::Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RunError::Spawn(e) | RunError::Stopped(e) => f.write_str(e),
        }
    }
}

/// The gh / git queries the Add project dialog is waiting on (pids): closing it stops them.
static GH_QUERIES: Mutex<Vec<u32>> = Mutex::new(Vec::new());
/// Short probes nobody stops by hand (xcode-select).
pub(crate) static OTHER_QUERIES: Mutex<Vec<u32>> = Mutex::new(Vec::new());

const T_STATUS: std::time::Duration = std::time::Duration::from_secs(15);
const T_API: std::time::Duration = std::time::Duration::from_secs(30);
const T_LIST: std::time::Duration = std::time::Duration::from_secs(60);
const T_GIT: std::time::Duration = std::time::Duration::from_secs(10);

fn run_text(cmd: Command, timeout: std::time::Duration) -> Result<(bool, String, String), RunError> {
    run_text_tracked(cmd, timeout, &GH_QUERIES)
}

/// Run to the end or to `timeout`, whichever is first, reading both streams as it goes (a 200-repo
/// JSON list is bigger than a pipe's buffer). The child leads its own process group, so a stop
/// takes its helpers with it; its pid sits in `tracker` meanwhile, for `stop_all`.
pub(crate) fn run_text_tracked(
    mut cmd: Command,
    timeout: std::time::Duration,
    tracker: &Mutex<Vec<u32>>,
) -> Result<(bool, String, String), RunError> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    own_group(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|e| RunError::Spawn(format!("could not run it: {e}")))?;
    let pid = child.id();
    if let Ok(mut t) = tracker.lock() {
        t.push(pid);
    }
    // B714: the readers are not joined when the query was stopped or timed out: a child the tree
    // kill missed (one a wrapper was still starting) can hold the pipes until it ends on its own
    let (o, e) = (
        read_in_background(child.stdout.take()),
        read_in_background(child.stderr.take()),
    );
    // B714: a stop (the pid taken out of `tracker`) is also acted on here: stop_all's tree kill can
    // miss a process that has only just started, so the wait kills the child itself until it is gone
    let started = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {}
            Err(_) => break None,
        }
        let stopped_now = tracker.lock().map(|t| !t.contains(&pid)).unwrap_or(false);
        if stopped_now {
            kill_tree(pid);
            let _ = child.kill();
        } else if started.elapsed() > timeout {
            kill_tree(pid);
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    };
    let stopped = tracker.lock().map(|mut t| {
        let was = t.contains(&pid);
        t.retain(|x| *x != pid);
        !was
    });
    match status {
        None => Err(RunError::Stopped(format!("no answer in {} s", timeout.as_secs()))),
        Some(_) if stopped.unwrap_or(false) => Err(RunError::Stopped("stopped".into())),
        Some(st) => Ok((
            st.success(),
            o.recv().unwrap_or_default(),
            e.recv().unwrap_or_default(),
        )),
    }
}

/// A pipe read to its end on its own thread; the answer comes on the channel.
fn read_in_background<R: Read + Send + 'static>(r: Option<R>) -> std::sync::mpsc::Receiver<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(read_all(r));
    });
    rx
}

fn read_all(r: Option<impl Read>) -> String {
    let mut buf = Vec::new();
    if let Some(mut r) = r {
        let _ = r.read_to_end(&mut buf);
    }
    String::from_utf8_lossy(&buf).into_owned()
}

/// Stop every query in `tracker` (the dialog closed). A stopped query answers `Stopped`.
pub(crate) fn stop_all(tracker: &Mutex<Vec<u32>>) -> usize {
    let pids: Vec<u32> = tracker
        .lock()
        .map(|mut t| std::mem::take(&mut *t))
        .unwrap_or_default();
    for pid in &pids {
        kill_tree(*pid);
    }
    pids.len()
}

/// The last line a failed tool printed, for the dialog.
fn last_line(text: &str) -> String {
    text.lines()
        .map(|l| strip_ansi(l).trim().to_string())
        .rfind(|l| !l.is_empty())
        .unwrap_or_else(|| "no output".into())
}

// ---- gh state -----------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub(crate) enum GhState {
    /// No gh on this machine: the command that installs it.
    Missing {
        install: String,
    },
    SignedOut,
    SignedIn {
        login: Option<String>,
    },
}

pub(crate) fn gh_state_at(gh: Option<&Path>) -> GhState {
    let missing = || GhState::Missing {
        install: install_hint(std::env::consts::OS),
    };
    let Some(gh) = gh else {
        return missing();
    };
    let mut cmd = tool_command(gh);
    cmd.args(["auth", "status", "--hostname", "github.com"])
        .env("GH_PROMPT_DISABLED", "1");
    match run_text(cmd, T_STATUS) {
        Err(RunError::Spawn(_)) => missing(),
        // no answer: offer the sign-in row rather than an endless "checking"
        Err(RunError::Stopped(_)) | Ok((false, _, _)) => GhState::SignedOut,
        Ok((true, out, err)) => {
            let login = parse_gh_login(&format!("{out}\n{err}")).or_else(|| {
                let mut c = tool_command(gh);
                c.args(["api", "user", "--jq", ".login"])
                    .env("GH_PROMPT_DISABLED", "1");
                run_text(c, T_API)
                    .ok()
                    .filter(|(ok, _, _)| *ok)
                    .map(|(_, o, _)| o.trim().to_string())
                    .filter(|l| !l.is_empty())
            });
            GhState::SignedIn { login }
        }
    }
}

#[tauri::command]
pub(crate) async fn gh_state() -> Result<GhState, String> {
    tauri::async_runtime::spawn_blocking(|| gh_state_at(resolve_tool("gh").as_deref()))
        .await
        .map_err(|e| format!("gh_state: {e}"))
}

// ---- the repository list ------------------------------------------------------------------------

type ListResult = Result<Vec<GhRepo>, String>;

const REPO_FIELDS: &str = "nameWithOwner,description,isPrivate,pushedAt,url";

fn repo_list(gh: &Path, owner: Option<&str>) -> Result<Vec<GhRepo>, String> {
    let mut cmd = tool_command(gh);
    cmd.args(["repo", "list"]);
    if let Some(o) = owner {
        cmd.arg(o);
    }
    cmd.args(["--limit", "200", "--json", REPO_FIELDS])
        .env("GH_PROMPT_DISABLED", "1");
    let (ok, out, err) = run_text(cmd, T_LIST).map_err(|e| e.to_string())?;
    if !ok {
        return Err(last_line(&err));
    }
    serde_json::from_str(&out).map_err(|e| format!("gh repo list: {e}"))
}

/// The signed-in user's repositories and every org's, merged and sorted by last push. An org that
/// refuses its list (SSO not authorized, say) is left out; the user's own list must succeed.
pub(crate) fn gh_repos_at(gh: &Path) -> Result<Vec<GhRepo>, String> {
    let mut cmd = tool_command(gh);
    cmd.args(["api", "user/orgs", "--paginate", "--jq", ".[].login"])
        .env("GH_PROMPT_DISABLED", "1");
    let orgs: Vec<String> = match run_text(cmd, T_API) {
        Ok((true, out, _)) => out
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(String::from)
            .collect(),
        Ok((false, _, err)) => {
            log::warn!("gh: the org list failed: {}", last_line(&err));
            Vec::new()
        }
        Err(e) => return Err(e.to_string()),
    };
    let results: Vec<(Option<String>, ListResult)> = std::thread::scope(|s| {
        let user = s.spawn(|| repo_list(gh, None));
        let per_org: Vec<_> = orgs
            .iter()
            .map(|o| (o.clone(), s.spawn(move || repo_list(gh, Some(o)))))
            .collect();
        let mut all = vec![(
            None,
            user.join()
                .unwrap_or_else(|_| Err("gh repo list panicked".into())),
        )];
        for (o, h) in per_org {
            all.push((Some(o), h.join().unwrap_or_else(|_| Err("panicked".into()))));
        }
        all
    });
    let mut lists = Vec::new();
    let mut left_out = 0;
    for (owner, r) in results {
        match (owner, r) {
            (_, Ok(list)) => lists.push(list),
            (None, Err(e)) => return Err(e),
            (Some(_), Err(_)) => left_out += 1,
        }
    }
    if left_out > 0 {
        // a count, not the names: problem reports carry this log
        log::warn!("gh: {left_out} org(s) refused their repository list; left out");
    }
    Ok(merge_repos(lists))
}

/// The dialog closed: stop the gh / git queries it was waiting on (state, list, origins).
#[tauri::command]
pub(crate) async fn gh_queries_stop() -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(|| Ok(stop_all(&GH_QUERIES)))
        .await
        .map_err(|e| format!("gh_queries_stop: {e}"))?
}

#[tauri::command]
pub(crate) async fn gh_repos() -> Result<Vec<GhRepo>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let gh = resolve_tool("gh").ok_or("The GitHub CLI (gh) is not installed.")?;
        gh_repos_at(&gh)
    })
    .await
    .map_err(|e| format!("gh_repos: {e}"))?
}

// ---- what is already on this machine ------------------------------------------------------------

/// `git -C <dir> remote get-url origin`, normalized; None on any error (no origin, not a repo).
pub(crate) fn origin_of(git: &Path, dir: &Path) -> Option<String> {
    let mut cmd = tool_command(git);
    cmd.arg("-C").arg(dir).args(["remote", "get-url", "origin"]);
    match run_text(cmd, T_GIT) {
        Ok((true, out, _)) => normalize_origin(out.trim()),
        _ => None,
    }
}

fn origins_of(git: Option<&Path>, dirs: &[PathBuf]) -> Vec<Option<String>> {
    let Some(git) = git else {
        return vec![None; dirs.len()];
    };
    // a few workers, not one process per folder at once
    let next = std::sync::atomic::AtomicUsize::new(0);
    let out = Mutex::new(vec![None; dirs.len()]);
    std::thread::scope(|s| {
        for _ in 0..dirs.len().min(8) {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(dir) = dirs.get(i) else { break };
                let o = if dir.join(".git").exists() {
                    origin_of(git, dir)
                } else {
                    None
                };
                if let Ok(mut v) = out.lock() {
                    v[i] = o;
                }
            });
        }
    });
    out.into_inner().unwrap_or_default()
}

fn same_dir(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

/// Subfolders of the roots that hold a `.git` or a `CLAUDE.md` and are not projects yet, sorted by
/// name, each once.
pub(crate) fn candidate_folders(roots: &[PathBuf], project_dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    for root in roots {
        let Ok(rd) = std::fs::read_dir(root) else {
            continue;
        };
        let mut here: Vec<PathBuf> = rd
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .filter(|p| {
                !p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with('.'))
            })
            .filter(|p| p.join(".git").exists() || p.join("CLAUDE.md").is_file())
            .filter(|p| !project_dirs.iter().any(|d| same_dir(d, p)))
            .collect();
        here.sort();
        for p in here {
            if !out.iter().any(|q| same_dir(q, &p)) {
                out.push(p);
            }
        }
    }
    out
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ProjectOrigin {
    pub id: String,
    pub label: String,
    pub dir: String,
    pub origin: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct LocalFolder {
    pub path: String,
    pub name: String,
    pub origin: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct LocalClones {
    /// Where a clone goes (`<this>/<name>`).
    pub clone_root: Option<String>,
    /// The home folder, so the dialog can show `~/...`.
    pub home: Option<String>,
    pub projects: Vec<ProjectOrigin>,
    pub folders: Vec<LocalFolder>,
}

/// (id, label, folder) of each project.
pub(crate) type ProjectDir = (String, String, PathBuf);

pub(crate) fn local_clones_at(
    git: Option<&Path>,
    projects: &[ProjectDir],
    roots: &[PathBuf],
    clone_root: Option<&Path>,
) -> LocalClones {
    let project_dirs: Vec<PathBuf> = projects.iter().map(|(_, _, d)| d.clone()).collect();
    let folders = candidate_folders(roots, &project_dirs);
    let mut all = project_dirs.clone();
    all.extend(folders.iter().cloned());
    let origins = origins_of(git, &all);
    let (p_origins, f_origins) = origins.split_at(project_dirs.len());
    LocalClones {
        clone_root: clone_root.map(|r| r.to_string_lossy().into_owned()),
        home: None,
        projects: projects
            .iter()
            .zip(p_origins)
            .map(|((id, label, dir), origin)| ProjectOrigin {
                id: id.clone(),
                label: label.clone(),
                dir: dir.to_string_lossy().into_owned(),
                origin: origin.clone(),
            })
            .collect(),
        folders: folders
            .iter()
            .zip(f_origins)
            .map(|(p, origin)| LocalFolder {
                path: p.to_string_lossy().into_owned(),
                name: p
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                origin: origin.clone(),
            })
            .collect(),
    }
}

/// The folder a clone goes into: the projects root (Settings > New sessions), or, when none is
/// set, the folder "New empty project" uses (its override from Settings, else ~/claude-projects).
fn clone_root(root_override: Option<&str>) -> Option<PathBuf> {
    crate::projects_root::projects_root()
        .or_else(|| crate::projects::empty_projects_root(dirs::home_dir().as_deref(), root_override).ok())
}

/// Both roots, once each: the "Folders on this Mac" group lists what is in either.
fn scan_roots(root_override: Option<&str>) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    for r in [
        crate::projects_root::projects_root(),
        crate::projects::empty_projects_root(dirs::home_dir().as_deref(), root_override).ok(),
    ]
    .into_iter()
    .flatten()
    {
        if !roots.iter().any(|q| same_dir(q, &r)) {
            roots.push(r);
        }
    }
    roots
}

#[tauri::command]
pub(crate) async fn local_clones(
    app: tauri::AppHandle,
    root_override: Option<String>,
) -> Result<LocalClones, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let agents = crate::agents::load_agents_config(&app)?;
        let projects: Vec<ProjectDir> = agents
            .iter()
            .map(|a| {
                (
                    a.id.clone(),
                    a.label.clone(),
                    crate::path::resolve_working_dir(&a.working_dir),
                )
            })
            .collect();
        let git = resolve_tool("git");
        let root = clone_root(root_override.as_deref());
        let mut lc = local_clones_at(
            git.as_deref(),
            &projects,
            &scan_roots(root_override.as_deref()),
            root.as_deref(),
        );
        lc.home = dirs::home_dir().map(|h| h.to_string_lossy().into_owned());
        Ok(lc)
    })
    .await
    .map_err(|e| format!("local_clones: {e}"))?
}

// ---- where a clone goes -------------------------------------------------------------------------

fn inspect_dir(git: Option<&Path>, p: &Path) -> DirState {
    if !p.exists() {
        DirState::Missing
    } else if p.join(".git").exists() {
        DirState::Git(git.and_then(|g| origin_of(g, p)))
    } else {
        DirState::Other
    }
}

/// The repository the field names, never a URL taken from the webview as is.
fn repo_of(repo: &str) -> Result<(String, String), String> {
    match classify_field(repo) {
        FieldKind::Repo { owner, name } => Ok((owner, name)),
        _ => Err(format!("Not a GitHub repository: {repo}")),
    }
}

pub(crate) fn plan_at(git: Option<&Path>, parent: &Path, owner: &str, name: &str) -> Destination {
    let want = format!("{owner}/{name}").to_ascii_lowercase();
    choose_destination(parent, name, &want, &|p| inspect_dir(git, p))
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ClonePlan {
    pub path: String,
    /// The folder is a clone of the same repository: Add it instead of cloning.
    pub already_cloned: bool,
}

#[tauri::command]
pub(crate) async fn clone_plan(
    repo: String,
    parent: Option<String>,
    root_override: Option<String>,
) -> Result<ClonePlan, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (owner, name) = repo_of(&repo)?;
        let parent = parent
            .filter(|p| !p.trim().is_empty())
            .map(PathBuf::from)
            .or_else(|| clone_root(root_override.as_deref()))
            .ok_or("No folder to clone into: set the projects root in Settings.")?;
        let d = plan_at(resolve_tool("git").as_deref(), &parent, &owner, &name);
        Ok(ClonePlan {
            path: d.path.to_string_lossy().into_owned(),
            already_cloned: d.already_cloned,
        })
    })
    .await
    .map_err(|e| format!("clone_plan: {e}"))?
}

// ---- cloning ------------------------------------------------------------------------------------

/// A running child the dialog can cancel: the flag, and the pid to kill (its process group on
/// macOS / Linux, its tree on Windows).
#[derive(Default)]
pub(crate) struct Ctl {
    cancelled: AtomicBool,
    pid: Mutex<Option<u32>>,
}

impl Ctl {
    fn set_pid(&self, pid: Option<u32>) {
        if let Ok(mut g) = self.pid.lock() {
            *g = pid;
        }
    }

    pub(crate) fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let pid = self.pid.lock().ok().and_then(|g| *g);
        if let Some(pid) = pid {
            kill_tree(pid);
        }
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

#[cfg(unix)]
fn own_group(cmd: &mut Command) {
    use std::os::unix::process::CommandExt;
    cmd.process_group(0);
}

#[cfg(not(unix))]
fn own_group(_cmd: &mut Command) {}

#[cfg(unix)]
fn kill_tree(pid: u32) {
    // the child leads its own group (`own_group`): git's helpers (remote-https, index-pack) go too
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
    }
}

#[cfg(not(unix))]
fn kill_tree(pid: u32) {
    let _ = crate::silent_command("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum CloneEvent {
    Started {
        path: String,
    },
    Progress {
        phase: String,
        percent: Option<u8>,
        size: Option<String>,
        speed: Option<String>,
    },
}

impl From<GitProgress> for CloneEvent {
    fn from(p: GitProgress) -> Self {
        CloneEvent::Progress {
            phase: p.phase,
            percent: p.percent,
            size: p.size,
            speed: p.speed,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum CloneOutcome {
    Done {
        path: String,
        name: String,
    },
    /// The destination is already a clone of this repository: nothing was cloned.
    AlreadyCloned {
        path: String,
    },
    Cancelled,
    Failed {
        reason: CloneErrorKind,
        message: String,
    },
}

/// Read a child's stream to its end, calling `on_chunk` for every `\r`- or `\n`-ended piece, and
/// return the last 64 KB of it.
fn pump(mut r: impl Read, on_chunk: &mut dyn FnMut(&str)) -> String {
    let mut pending: Vec<u8> = Vec::new();
    let mut all: Vec<u8> = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        let n = match r.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        pending.extend_from_slice(&buf[..n]);
        all.extend_from_slice(&buf[..n]);
        if all.len() > 64 * 1024 {
            all.drain(..all.len() - 64 * 1024);
        }
        if let Some(end) = pending.iter().rposition(|b| *b == b'\r' || *b == b'\n') {
            let done: Vec<u8> = pending.drain(..=end).collect();
            for chunk in split_progress_chunks(&String::from_utf8_lossy(&done)) {
                on_chunk(chunk);
            }
        }
    }
    if !pending.is_empty() {
        for chunk in split_progress_chunks(&String::from_utf8_lossy(&pending)) {
            on_chunk(chunk);
        }
    }
    String::from_utf8_lossy(&all).into_owned()
}

/// `git clone --progress -- <url> <dest>`. `dest` must not exist: a folder this clone did not
/// create is never removed. On cancel or failure the half-made folder is removed.
pub(crate) fn run_clone(
    git: &Path,
    url: &str,
    dest: &Path,
    git_config: &[String],
    ctl: &Ctl,
    on: &dyn Fn(GitProgress),
) -> CloneOutcome {
    if ctl.is_cancelled() {
        return CloneOutcome::Cancelled;
    }
    if let Some(parent) = dest.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            return CloneOutcome::Failed {
                reason: CloneErrorKind::Other,
                message: format!("Could not create {}: {e}", parent.display()),
            };
        }
    }
    // B144 review: no check-then-spawn. `create_dir` fails when the folder exists, so the folder git
    // clones into (an empty one is allowed) is one THIS clone made - the only kind it may remove.
    if let Err(e) = std::fs::create_dir(dest) {
        let message = if e.kind() == std::io::ErrorKind::AlreadyExists {
            format!("{} already exists.", dest.display())
        } else {
            format!("Could not create {}: {e}", dest.display())
        };
        return CloneOutcome::Failed {
            reason: CloneErrorKind::Other,
            message,
        };
    }
    let mut cmd = tool_command(git);
    cmd.args(git_config)
        .args(["clone", "--progress", "--"])
        .arg(url)
        .arg(dest)
        // never wait for a password on a terminal nobody sees: fail, and say "Sign in to GitHub"
        .env("GIT_TERMINAL_PROMPT", "0")
        // Git Credential Manager (Windows) must not open a window of its own either
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    own_group(&mut cmd);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return CloneOutcome::Failed {
                reason: CloneErrorKind::Other,
                message: format!("Could not run git: {e}"),
            }
        }
    };
    ctl.set_pid(Some(child.id()));
    if ctl.is_cancelled() {
        kill_tree(child.id());
    }
    let stderr = child.stderr.take();
    let text = stderr
        .map(|s| {
            pump(s, &mut |chunk| {
                if let Some(p) = parse_progress_line(chunk) {
                    on(p);
                }
            })
        })
        .unwrap_or_default();
    let status = child.wait();
    ctl.set_pid(None);
    // only reached after our own create_dir succeeded
    let remove_half_made = || {
        if dest.exists() {
            if let Err(e) = std::fs::remove_dir_all(dest) {
                log::warn!("clone: could not remove the half-made folder: {e}");
            }
        }
    };
    if ctl.is_cancelled() {
        remove_half_made();
        return CloneOutcome::Cancelled;
    }
    match status {
        Ok(s) if s.success() => CloneOutcome::Done {
            path: dest.to_string_lossy().into_owned(),
            name: dest
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
        },
        Ok(_) => {
            remove_half_made();
            let (reason, message) = classify_clone_error(&text);
            CloneOutcome::Failed { reason, message }
        }
        Err(e) => {
            remove_half_made();
            CloneOutcome::Failed {
                reason: CloneErrorKind::Other,
                message: format!("git: {e}"),
            }
        }
    }
}

/// `git -c` pairs that make a signed-in gh answer git's credential questions for github.com, for
/// one command only: nothing is written to any gitconfig. The first pair empties the helper list
/// (so a stale keychain entry is not asked first), the second runs `gh auth git-credential` - what
/// `gh auth setup-git` would write globally. The path is single-quoted for the shell git runs a
/// `!` helper in.
pub(crate) fn gh_credential_config(gh: &Path) -> Vec<String> {
    let quoted = format!("'{}'", gh.to_string_lossy().replace('\'', "'\\''"));
    vec![
        "-c".into(),
        "credential.https://github.com.helper=".into(),
        "-c".into(),
        format!("credential.https://github.com.helper=!{quoted} auth git-credential"),
    ]
}

/// The clones running now, by the id the dialog gave them.
static CLONES: Mutex<Vec<(String, Arc<Ctl>)>> = Mutex::new(Vec::new());

/// Cancels that arrived before their clone was registered (B144 review: a cancel in the first
/// moments was lost). Bounded; always locked after `CLONES`.
static EARLY_CANCELS: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub(crate) fn register(id: &str) -> Result<Arc<Ctl>, String> {
    let mut g = CLONES.lock().map_err(|_| "clone registry poisoned")?;
    if g.iter().any(|(i, _)| i == id) {
        return Err(format!("clone {id} is already running"));
    }
    let ctl = Arc::new(Ctl::default());
    if let Ok(mut early) = EARLY_CANCELS.lock() {
        if let Some(at) = early.iter().position(|e| e == id) {
            early.remove(at);
            ctl.cancel();
        }
    }
    g.push((id.to_string(), ctl.clone()));
    Ok(ctl)
}

/// Cancel a clone: now, or as soon as it registers. True when it was running.
pub(crate) fn cancel_clone(id: &str) -> bool {
    let Ok(g) = CLONES.lock() else { return false };
    if let Some((_, c)) = g.iter().find(|(i, _)| i == id) {
        c.cancel();
        return true;
    }
    if let Ok(mut early) = EARLY_CANCELS.lock() {
        if !early.iter().any(|e| e == id) {
            if early.len() >= 64 {
                early.remove(0);
            }
            early.push(id.to_string());
        }
    }
    false
}

fn unregister(id: &str) {
    if let Ok(mut g) = CLONES.lock() {
        g.retain(|(i, _)| i != id);
    }
}

#[tauri::command]
pub(crate) async fn clone_repo(
    id: String,
    repo: String,
    parent: Option<String>,
    root_override: Option<String>,
    on_event: Channel<CloneEvent>,
) -> Result<CloneOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // registered before anything else, so a cancel from the first moment on reaches it
        let ctl = register(&id)?;
        let outcome = clone_registered(&ctl, &repo, parent, root_override, &on_event);
        unregister(&id);
        let kind = match &outcome {
            Ok(CloneOutcome::Done { .. }) => "done",
            Ok(CloneOutcome::AlreadyCloned { .. }) => "already cloned",
            Ok(CloneOutcome::Cancelled) => "cancelled",
            Ok(CloneOutcome::Failed { reason, .. }) => match reason {
                CloneErrorKind::Auth => "failed (auth)",
                CloneErrorKind::Network => "failed (network)",
                CloneErrorKind::Other => "failed",
            },
            Err(_) => "refused",
        };
        // ids and outcomes only: problem reports carry this log, and repository names and local
        // paths can be private
        log::info!("clone {id}: {kind}");
        outcome
    })
    .await
    .map_err(|e| format!("clone_repo: {e}"))?
}

fn clone_registered(
    ctl: &Ctl,
    repo: &str,
    parent: Option<String>,
    root_override: Option<String>,
    on_event: &Channel<CloneEvent>,
) -> Result<CloneOutcome, String> {
    let (owner, name) = repo_of(repo)?;
    let Some(git) = resolve_tool("git") else {
        return Ok(CloneOutcome::Failed {
            reason: CloneErrorKind::Other,
            message: "git was not found on this machine. Install git, then Retry.".into(),
        });
    };
    let parent = parent
        .filter(|p| !p.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| clone_root(root_override.as_deref()))
        .ok_or("No folder to clone into: set the projects root in Settings.")?;
    let dest = plan_at(Some(&git), &parent, &owner, &name);
    if ctl.is_cancelled() {
        return Ok(CloneOutcome::Cancelled);
    }
    if dest.already_cloned {
        return Ok(CloneOutcome::AlreadyCloned {
            path: dest.path.to_string_lossy().into_owned(),
        });
    }
    let _ = on_event.send(CloneEvent::Started {
        path: dest.path.to_string_lossy().into_owned(),
    });
    let url = format!("https://github.com/{owner}/{name}.git");
    // B144 review: a user signed in to gh before (with the ssh protocol, say) never ran
    // `gh auth setup-git`, so git had no way to read a private repository. Lend gh's helper to
    // this clone when gh is signed in.
    let git_config = resolve_tool("gh")
        .filter(|gh| matches!(gh_state_at(Some(gh)), GhState::SignedIn { .. }))
        .map(|gh| gh_credential_config(&gh))
        .unwrap_or_default();
    Ok(run_clone(&git, &url, &dest.path, &git_config, ctl, &|p| {
        let _ = on_event.send(p.into());
    }))
}

/// Stop a clone; its half-made folder is removed by `clone_repo` as it returns. False: it had not
/// started yet - it is then cancelled the moment it registers.
#[tauri::command]
pub(crate) async fn clone_cancel(id: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(cancel_clone(&id)))
        .await
        .map_err(|e| format!("clone_cancel: {e}"))?
}

// ---- gh's browser sign-in -----------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum LoginEvent {
    /// The one-time code, and the page to enter it on: the app opens that page (gh does not, when
    /// its output is a pipe).
    Code { code: String, url: String },
    /// Approved; `gh auth setup-git` is running.
    SettingUpGit,
}

/// The page gh uses when it names none.
const DEVICE_PAGE: &str = "https://github.com/login/device";

/// `gh auth login --web` with its output piped. gh 2.92 then runs non-interactively (measured
/// 2026-10-13 against a throwaway GH_CONFIG_DIR): it prints the one-time code and "Open this URL to
/// continue in your web browser: <url>", never opens a browser and never reads stdin, so the code
/// and the page go to the dialog, which opens the page. An older gh that asks "Press Enter to open
/// github.com in your browser" gets its Enter. Then wait for the approval, and `gh auth setup-git`
/// so git clones private repositories through gh's credential helper.
pub(crate) fn run_login(gh: &Path, ctl: &Ctl, on: &(dyn Fn(LoginEvent) + Sync)) -> Result<(), String> {
    let mut cmd = tool_command(gh);
    cmd.args([
        "auth",
        "login",
        "--hostname",
        "github.com",
        "--git-protocol",
        "https",
        "--web",
    ])
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    own_group(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("Could not run gh: {e}"))?;
    ctl.set_pid(Some(child.id()));
    if ctl.is_cancelled() {
        kill_tree(child.id());
    }
    let stdin = Mutex::new(child.stdin.take());
    let out = child.stdout.take();
    let err = child.stderr.take();
    // (code, url, sent)
    let seen: Mutex<(Option<String>, Option<String>, bool)> = Mutex::new((None, None, false));
    let read = |chunk: &str| {
        let Ok(mut g) = seen.lock() else { return };
        if let Some(code) = parse_one_time_code(chunk) {
            g.0.get_or_insert(code);
        }
        if let Some(url) = parse_device_url(chunk) {
            g.1.get_or_insert(url);
        }
        if chunk.contains("Press Enter") {
            g.1.get_or_insert_with(|| DEVICE_PAGE.to_string());
            if let Ok(mut s) = stdin.lock() {
                if let Some(s) = s.as_mut() {
                    let _ = s.write_all(b"\n");
                    let _ = s.flush();
                }
            }
        }
        if let (Some(code), Some(url), false) = (&g.0, &g.1, g.2) {
            on(LoginEvent::Code {
                code: code.clone(),
                url: url.clone(),
            });
            g.2 = true;
        }
    };
    let (out_text, err_text) = std::thread::scope(|s| {
        let a = s.spawn(|| out.map(|o| pump(o, &mut |c| read(c))).unwrap_or_default());
        let b = s.spawn(|| err.map(|e| pump(e, &mut |c| read(c))).unwrap_or_default());
        (a.join().unwrap_or_default(), b.join().unwrap_or_default())
    });
    if let Ok(mut g) = stdin.lock() {
        g.take();
    }
    let status = child.wait();
    ctl.set_pid(None);
    if ctl.is_cancelled() {
        return Err("Sign-in cancelled.".into());
    }
    match status {
        Ok(s) if s.success() => {}
        Ok(_) => return Err(last_line(&format!("{out_text}\n{err_text}"))),
        Err(e) => return Err(format!("gh: {e}")),
    }
    on(LoginEvent::SettingUpGit);
    let mut setup = tool_command(gh);
    setup.args(["auth", "setup-git", "--hostname", "github.com"]);
    match run_text(setup, T_API) {
        Ok((true, _, _)) => Ok(()),
        // signed in all the same: the list loads, and a clone passes gh's helper itself
        Ok((false, _, e)) => {
            log::warn!("gh auth setup-git failed: {}", last_line(&e));
            Ok(())
        }
        Err(e) => {
            log::warn!("gh auth setup-git: {e}");
            Ok(())
        }
    }
}

/// The sign-in running now (one at a time).
static LOGIN: Mutex<Option<Arc<Ctl>>> = Mutex::new(None);

#[tauri::command]
pub(crate) async fn gh_login(on_event: Channel<LoginEvent>) -> Result<GhState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let gh = resolve_tool("gh").ok_or("The GitHub CLI (gh) is not installed.")?;
        let ctl = Arc::new(Ctl::default());
        {
            let mut g = LOGIN.lock().map_err(|_| "sign-in registry poisoned")?;
            if let Some(old) = g.take() {
                old.cancel();
            }
            *g = Some(ctl.clone());
        }
        let result = run_login(&gh, &ctl, &|ev| {
            let _ = on_event.send(ev);
        });
        if let Ok(mut g) = LOGIN.lock() {
            if g.as_ref().is_some_and(|c| Arc::ptr_eq(c, &ctl)) {
                *g = None;
            }
        }
        result?;
        Ok(gh_state_at(Some(&gh)))
    })
    .await
    .map_err(|e| format!("gh_login: {e}"))?
}

#[tauri::command]
pub(crate) async fn gh_login_cancel() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let ctl = LOGIN.lock().ok().and_then(|g| g.clone());
        Ok(ctl.map(|c| c.cancel()).is_some())
    })
    .await
    .map_err(|e| format!("gh_login_cancel: {e}"))?
}

#[cfg(test)]
mod tests;
