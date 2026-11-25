//! B279: the app identifier moved (`OLD_IDENTIFIER` -> the identifier in `tauri.conf.json`; B590: a
//! second hop, `PREV_IDENTIFIER` -> `NEW_IDENTIFIER`, see `old_identifiers_for`), and the
//! identifier names every per-user folder the app keeps: settings and the agents config (app config
//! dir), the WebView's storage (layout, settings, drafts in localStorage), logs, the session host's
//! token and logs. A plain switch would start every existing install from zero, so this runs at the
//! very start of `run()` - before any plugin (the logger opens its file in the log dir) and before
//! Tauri creates the main window (the WebView creates its data folder) - and COPIES each old folder
//! to its new place.
//!
//! Rules:
//!   * copy, never move or delete: the old folder stays as the fallback for an older build (rolling
//!     back to a tag before B279 finds its data where it left it, as of the update);
//!   * DONE means the marker `.migration-complete` inside the new folder, never "the new folder
//!     exists": start-up itself creates new folders (the WebView, the logger, the control token),
//!     so a failed or partial copy must not read as done. A new folder without the marker is
//!     completed by a later start: what is missing is copied in (nothing in it is overwritten), and
//!     the must-haves below are taken from the old folder - for `COMPLETE_WITHIN` after the first
//!     try; after that the marker is written anyway (logged), so days of new use are never
//!     replaced by an old snapshot;
//!   * MUST-HAVES: `session-host/token` (hosts the old build started re-attach with it) and the
//!     WebView's `Local Storage`. A copy missing one is renamed into place WITHOUT the marker;
//!   * one start at a time: the migration runs before the single-instance check (a double click, a
//!     `--spawn`, a `coorbit://` link can start two at once), so it holds `<new>.migration-lock`
//!     next to the new folder; a second start waits for it, then finds the marker. A lock older
//!     than `STALE_LOCK` is a crashed start's and is taken over;
//!   * no half-copied folder can look complete: a fresh copy goes into `<new>.migrating-<pid>` and
//!     is renamed onto `<new>` when it is whole; a temp left by a crash is deleted (only while
//!     holding the lock) and the copy redone;
//!   * the old build's WebView may still be running (an update restarts the app while the old
//!     process and its WebView2 helpers are still exiting): the copy waits until the old
//!     `EBWebView/lockfile` is free, so localStorage is not copied while it is being written. A
//!     file that vanishes mid-copy is skipped; a file that cannot be read fails the attempt, which
//!     is retried; the LAST attempt is best-effort (copies what it can, lists what failed);
//!   * skipped: lock files (re-created by their owner, and exclusively held while it runs), the
//!     per-launch control-token files (secrets of a launch that is over), the session host's exe
//!     copies (`session-host/bin`, re-made per build; a running host holds its own) and spawn plans
//!     (`session-host/plans`, which carry the token), and the WebView's caches (re-built on demand,
//!     and most of its size);
//!   * the logger is not up yet, so the outcome is kept and logged from `setup` (`log_report`).
//!
//! WHERE (Tauri 2's path resolver, `tauri/src/path/desktop.rs`: every app dir is `<base>/<id>`):
//!   * Windows: `%APPDATA%\<id>` (config + data) and `%LOCALAPPDATA%\<id>` (local data: the
//!     WebView2 user data folder `EBWebView`, `logs`, `session-host`; also the cache dir);
//!   * macOS: `~/Library/Application Support/<id>` (config, data, local data), `~/Library/Logs/<id>`,
//!     `~/Library/WebKit/<id>` (WKWebView's website data of a bundled app); `~/Library/Caches/<id>`
//!     is not copied (caches only; nothing in the app reads it);
//!   * Linux: `~/.config/<id>`, `~/.local/share/<id>` (local data, logs, the WebView's data).

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// The identifier every build before B279 shipped with.
pub(crate) const OLD_IDENTIFIER: &str = "com.tarkowski.claude-launcher";
/// The identifier from B279 (2026-10-22) to the rename to Mizar (B590).
pub(crate) const PREV_IDENTIFIER: &str = "com.ptarkowski.coorbit";
/// The identifier since B590 (owner 2026-11-20, his D2: the identifier follows the name, with a
/// one-time copy of the settings) - `tauri.conf.json`.
pub(crate) const NEW_IDENTIFIER: &str = "com.ptarkowski.mizar";
/// The QA audit twin's identifiers (`e2e/audit-build.json`): `<identifier>-audit`.
pub(crate) const AUDIT_SUFFIX: &str = "-audit";

/// Inside the new folder: written last, when everything that matters is there.
const MARKER: &str = ".migration-complete";
/// Inside the new folder: a copy that still misses a must-have; holds the first try's unix time.
const PENDING: &str = ".migration-pending";
/// The must-haves (relative to a location's root), counted only where the old folder has them.
const MUST_TOKEN: &str = "session-host/token";
const MUST_LOCAL_STORAGE: &str = "EBWebView/Default/Local Storage";
/// A lock this old belongs to a start that crashed.
const STALE_LOCK: Duration = Duration::from_secs(10 * 60);
/// How long a later start keeps completing the must-haves from the old folder.
const COMPLETE_WITHIN: Duration = Duration::from_secs(24 * 60 * 60);

/// The older identifiers whose folders the identity `identifier` inherits, newest first: the
/// shipped one and its audit twin. B590: a chain - Mizar takes Coorbit's folders (his data since
/// 2026-10-22) and, where a copy never ran Coorbit, the first identifier's; a Coorbit build (a
/// rollback) still takes the first one's. Any other identifier (a fork, a test build) inherits
/// nothing.
pub(crate) fn old_identifiers_for(identifier: &str) -> Vec<String> {
    let chain = [NEW_IDENTIFIER, PREV_IDENTIFIER, OLD_IDENTIFIER];
    for suffix in ["", AUDIT_SUFFIX] {
        if let Some(i) = chain.iter().position(|id| identifier == format!("{id}{suffix}")) {
            return chain[i + 1..].iter().map(|id| format!("{id}{suffix}")).collect();
        }
    }
    Vec::new()
}

/// B590: the folder `new` inherits from, per location: the newest older identifier that has one
/// under `base` (the copy is whole folders, never a merge of two generations). Review (medium): a
/// folder whose own migration never finished (no marker; its start-up created it anyway) does not
/// beat an even older folder that holds the data - it wins only when nothing older is there.
pub(crate) fn source_for(base: &Path, olds: &[String]) -> Option<PathBuf> {
    let present: Vec<PathBuf> = olds
        .iter()
        .map(|id| base.join(id))
        .filter(|p| p.is_dir())
        .collect();
    let last = present.len().checked_sub(1)?;
    present
        .iter()
        .enumerate()
        .find(|(i, p)| *i == last || p.join(MARKER).is_file())
        .map(|(_, p)| p.clone())
}

/// The base folders whose `<base>/<identifier>` child this app uses on this platform, deduplicated
/// (on Windows the config and data bases are one folder; on macOS three of them are).
pub(crate) fn base_dirs() -> Vec<PathBuf> {
    #[allow(unused_mut)]
    let mut bases: Vec<Option<PathBuf>> = vec![dirs::config_dir(), dirs::data_dir(), dirs::data_local_dir()];
    #[cfg(target_os = "macos")]
    if let Some(home) = dirs::home_dir() {
        bases.push(Some(home.join("Library").join("Logs")));
        bases.push(Some(home.join("Library").join("WebKit")));
    }
    let mut out: Vec<PathBuf> = Vec::new();
    for b in bases.into_iter().flatten() {
        if !out.contains(&b) {
            out.push(b);
        }
    }
    out
}

/// How the migration waits and copies; `Opts::startup` in the app, short waits in tests.
pub(crate) struct Opts<'a> {
    /// Waits between attempts at a fresh copy; the attempt after the last wait is best-effort.
    pub waits: &'a [Duration],
    /// How long to wait for the old WebView to let go of its folder.
    pub webview_wait: Duration,
    /// How long a second start waits for the first one's migration.
    pub lock_wait: Duration,
    /// Copies one file (`std::fs::copy`; tests inject failures).
    pub copy: &'a dyn Fn(&Path, &Path) -> io::Result<u64>,
}

fn fs_copy(from: &Path, to: &Path) -> io::Result<u64> {
    std::fs::copy(from, to)
}

impl Opts<'static> {
    pub(crate) fn startup() -> Self {
        const WAITS: [Duration; 3] = [
            Duration::from_millis(500),
            Duration::from_secs(1),
            Duration::from_secs(2),
        ];
        Opts {
            waits: &WAITS,
            webview_wait: Duration::from_secs(30),
            lock_wait: Duration::from_secs(90),
            copy: &fs_copy,
        }
    }
}

/// What one location's migration did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// No old folder: a fresh install, or this location was never used.
    NothingOld,
    /// The new folder carries the marker: never touched again.
    AlreadyThere,
    /// Copied (a fresh copy, or a later start completing one). `failed` = what could not be copied;
    /// `complete` = the marker was written (no must-have missing).
    Copied {
        files: usize,
        skipped: Vec<String>,
        failed: Vec<String>,
        complete: bool,
    },
    /// The must-haves were still missing after `COMPLETE_WITHIN`: marked done without them.
    GaveUp,
    /// Not now (another start holds the migration, or a running instance holds the new WebView
    /// folder); a later start goes on.
    Busy(String),
    /// Nothing could be put in place; the old folder is intact and a later start tries again.
    Failed(String),
}

/// Lock files: re-created by whoever owns them, and held exclusively while it runs.
const LOCK_FILES: &[&str] = &[
    "lockfile",
    "LOCK",
    "SingletonLock",
    "SingletonSocket",
    "SingletonCookie",
];
/// The per-launch control token (`control_token::token_file_name`): a secret of a launch that is over.
const CONTROL_TOKEN_PREFIX: &str = "control-token-";
/// Chromium (WebView2) cache folders inside `EBWebView`: re-built on demand.
const WEBVIEW_CACHES: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "GrShaderCache",
    "ShaderCache",
    "GraphiteDawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "Crashpad",
];

fn parts_of(rel: &Path) -> Vec<String> {
    rel.components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect()
}

fn shown(rel: &Path) -> String {
    rel.to_string_lossy().replace('\\', "/")
}

/// Whether the entry at `rel` (relative to the location's root) is left out of the copy.
pub(crate) fn is_skipped(rel: &Path, is_dir: bool) -> bool {
    let parts = parts_of(rel);
    let Some(name) = parts.last() else {
        return false;
    };
    if is_dir {
        if parts.len() == 2 && parts[0] == "session-host" && (parts[1] == "bin" || parts[1] == "plans") {
            return true;
        }
        let in_webview = parts[..parts.len() - 1].iter().any(|p| p == "EBWebView");
        return in_webview && WEBVIEW_CACHES.contains(&name.as_str());
    }
    LOCK_FILES.contains(&name.as_str())
        || name.starts_with(CONTROL_TOKEN_PREFIX)
        || ((name == MARKER || name == PENDING) && parts.len() == 1)
}

/// Whether a path that failed to copy (relative, `/`-separated) is or holds a must-have.
fn is_must_have(failed: &str) -> bool {
    let f = failed.split(" (").next().unwrap_or(failed);
    [MUST_TOKEN, MUST_LOCAL_STORAGE]
        .iter()
        .any(|m| f == *m || f.starts_with(&format!("{m}/")) || m.starts_with(&format!("{f}/")))
}

/// Whether a running WebView2 holds the `EBWebView` folder under `dir` (its `lockfile` is open
/// exclusively while the browser process lives - MEASURED on a running launcher: os error 32).
fn webview_held(dir: &Path) -> bool {
    let lockfile = dir.join("EBWebView").join("lockfile");
    if !lockfile.exists() {
        return false;
    }
    #[cfg(windows)]
    {
        match std::fs::OpenOptions::new().read(true).write(true).open(&lockfile) {
            Ok(_) => false,
            Err(e) => e.raw_os_error() == Some(32), // ERROR_SHARING_VIOLATION
        }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Wait up to `within` for the WebView under `dir` to let go. Returns whether it did.
fn wait_webview_free(dir: &Path, within: Duration) -> bool {
    let t0 = Instant::now();
    while webview_held(dir) {
        if t0.elapsed() >= within {
            return false;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    true
}

struct LockGuard(PathBuf);

impl Drop for LockGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn sibling(new: &Path, suffix: &str) -> Option<PathBuf> {
    Some(
        new.parent()?
            .join(format!("{}{suffix}", new.file_name()?.to_string_lossy())),
    )
}

fn older_than(p: &Path, age: Duration) -> bool {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .is_some_and(|d| d > age)
}

/// Take `<new>.migration-lock`, waiting up to `wait` for another start's; Err = busy.
fn take_lock(new: &Path, wait: Duration) -> Result<LockGuard, String> {
    let lock = sibling(new, ".migration-lock").ok_or("no lock path")?;
    let t0 = Instant::now();
    loop {
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock)
        {
            Ok(mut f) => {
                use std::io::Write;
                let _ = write!(f, "{}", std::process::id());
                return Ok(LockGuard(lock));
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                if older_than(&lock, STALE_LOCK) {
                    let _ = std::fs::remove_file(&lock);
                    continue;
                }
                if t0.elapsed() >= wait {
                    return Err(format!("another start holds {}", lock.display()));
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(format!("lock {}: {e}", lock.display())),
        }
    }
}

/// Delete every `<new>.migrating-*` sibling. Called only while holding the lock, so none is live.
fn remove_temps(new: &Path) {
    let (Some(parent), Some(name)) = (new.parent(), new.file_name()) else {
        return;
    };
    let prefix = format!("{}.migrating-", name.to_string_lossy());
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    for e in entries.flatten() {
        if e.file_name().to_string_lossy().starts_with(&prefix) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

/// Rename, retried briefly (a scanner may hold a handle inside a just-written folder).
fn rename_retrying(from: &Path, to: &Path) -> io::Result<()> {
    let mut last = None;
    for i in 0..5 {
        if i > 0 {
            std::thread::sleep(Duration::from_millis(200));
        }
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) => last = Some(e),
        }
    }
    Err(last.unwrap_or_else(|| io::Error::other("rename")))
}

struct Tally<'a> {
    files: usize,
    skipped: Vec<String>,
    failed: Vec<String>,
    copy: &'a dyn Fn(&Path, &Path) -> io::Result<u64>,
}

/// Copy `src` into the NEW folder `dst` (created here, never its parents: a temp that vanished -
/// another start deleting it - fails the copy instead of being re-made half-empty). Entries that
/// cannot be copied go into `failed`; Err only when `dst` itself cannot be made or written.
fn copy_tree(src: &Path, dst: &Path, rel: &Path, t: &mut Tally) -> io::Result<()> {
    let entries = match std::fs::read_dir(src) {
        Ok(e) => e,
        Err(e) if e.kind() == io::ErrorKind::NotFound && !rel.as_os_str().is_empty() => {
            t.skipped.push(format!("{} (vanished)", shown(rel)));
            return Ok(());
        }
        Err(e) if !rel.as_os_str().is_empty() => {
            t.failed.push(format!("{} ({e})", shown(rel)));
            return Ok(());
        }
        Err(e) => return Err(e),
    };
    std::fs::create_dir(dst)?;
    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(e) => {
                t.failed.push(format!("{} ({e})", shown(rel)));
                continue;
            }
        };
        let name = entry.file_name();
        let rel_child = rel.join(&name);
        let meta = match std::fs::symlink_metadata(entry.path()) {
            Ok(m) => m,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                t.skipped.push(format!("{} (vanished)", shown(&rel_child)));
                continue;
            }
            Err(e) => {
                t.failed.push(format!("{} ({e})", shown(&rel_child)));
                continue;
            }
        };
        if meta.file_type().is_symlink() {
            t.skipped.push(format!("{} (link)", shown(&rel_child)));
            continue;
        }
        if is_skipped(&rel_child, meta.is_dir()) {
            t.skipped.push(shown(&rel_child));
            continue;
        }
        let target = dst.join(&name);
        if meta.is_dir() {
            copy_tree(&entry.path(), &target, &rel_child, t)?;
        } else {
            match (t.copy)(&entry.path(), &target) {
                Ok(_) => t.files += 1,
                Err(_) if !dst.is_dir() => {
                    return Err(io::Error::new(
                        io::ErrorKind::NotFound,
                        format!("{} vanished mid-copy", dst.display()),
                    ))
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    t.skipped.push(format!("{} (vanished)", shown(&rel_child)));
                }
                Err(e) => t.failed.push(format!("{} ({e})", shown(&rel_child))),
            }
        }
    }
    Ok(())
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn write_marker(dir: &Path, old: &Path) -> io::Result<()> {
    std::fs::write(dir.join(MARKER), format!("copied from {}\n", old.display()))?;
    let _ = std::fs::remove_file(dir.join(PENDING));
    Ok(())
}

/// One attempt at a fresh copy (`new` absent; the lock held). `best_effort` = put what was copied
/// in place even if some entries failed.
fn fresh_copy(
    old: &Path,
    new: &Path,
    best_effort: bool,
    copy: &dyn Fn(&Path, &Path) -> io::Result<u64>,
) -> Outcome {
    let Some(temp) = sibling(new, &format!(".migrating-{}", std::process::id())) else {
        return Outcome::Failed(format!("{} has no folder name", new.display()));
    };
    remove_temps(new);
    let mut t = Tally {
        files: 0,
        skipped: Vec::new(),
        failed: Vec::new(),
        copy,
    };
    if let Err(e) = copy_tree(old, &temp, Path::new(""), &mut t) {
        let _ = std::fs::remove_dir_all(&temp);
        return Outcome::Failed(e.to_string());
    }
    if !t.failed.is_empty() && !best_effort {
        let _ = std::fs::remove_dir_all(&temp);
        return Outcome::Failed(format!("could not copy: {}", t.failed.join(", ")));
    }
    let complete = !t.failed.iter().any(|f| is_must_have(f));
    let flagged = if complete {
        write_marker(&temp, old)
    } else {
        std::fs::write(temp.join(PENDING), unix_now().to_string())
    };
    if let Err(e) = flagged {
        let _ = std::fs::remove_dir_all(&temp);
        return Outcome::Failed(format!("marker: {e}"));
    }
    if let Err(e) = rename_retrying(&temp, new) {
        let _ = std::fs::remove_dir_all(&temp);
        return Outcome::Failed(format!("rename into place: {e}"));
    }
    Outcome::Copied {
        files: t.files,
        skipped: t.skipped,
        failed: t.failed,
        complete,
    }
}

/// Copy into `dst` what `src` has and `dst` lacks; nothing in `dst` is overwritten. The WebView's
/// folder is not merged (mixing two browser profiles' databases); its must-have is replaced whole.
fn copy_missing(src: &Path, dst: &Path, rel: &Path, t: &mut Tally) {
    let Ok(entries) = std::fs::read_dir(src) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let rel_child = rel.join(&name);
        let Ok(meta) = std::fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if meta.file_type().is_symlink()
            || is_skipped(&rel_child, meta.is_dir())
            || parts_of(&rel_child).first().is_some_and(|p| p == "EBWebView")
        {
            continue;
        }
        let target = dst.join(&name);
        let temp = dst.join(format!(
            "{}.migrating-{}",
            name.to_string_lossy(),
            std::process::id()
        ));
        if target.exists() {
            if meta.is_dir() && target.is_dir() {
                copy_missing(&entry.path(), &target, &rel_child, t);
            }
            continue;
        }
        let copied = if meta.is_dir() {
            let before = t.failed.len();
            let _ = std::fs::remove_dir_all(&temp);
            copy_tree(&entry.path(), &temp, &rel_child, t).and_then(|_| {
                if t.failed.len() == before {
                    Ok(())
                } else {
                    Err(io::Error::other("partial"))
                }
            })
        } else {
            (t.copy)(&entry.path(), &temp).map(|_| t.files += 1)
        };
        match copied.and_then(|_| rename_retrying(&temp, &target)) {
            Ok(()) => {}
            Err(e) => {
                let _ = std::fs::remove_dir_all(&temp);
                let _ = std::fs::remove_file(&temp);
                if e.to_string() != "partial" {
                    t.failed.push(format!("{} ({e})", shown(&rel_child)));
                }
            }
        }
    }
}

/// Replace `new/<rel>` (a folder) with a whole copy of `old/<rel>`. Err = left as it was.
fn replace_whole(old: &Path, new: &Path, rel: &str, t: &mut Tally) -> Result<(), String> {
    let (src, dst) = (old.join(rel), new.join(rel));
    let parent = dst.parent().ok_or("no parent")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temp = parent.join(format!(
        "{}.migrating-{}",
        dst.file_name().unwrap_or_default().to_string_lossy(),
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&temp);
    let mut sub = Tally {
        files: 0,
        skipped: Vec::new(),
        failed: Vec::new(),
        copy: t.copy,
    };
    let result = copy_tree(&src, &temp, Path::new(rel), &mut sub)
        .map_err(|e| e.to_string())
        .and_then(|_| {
            if sub.failed.is_empty() {
                Ok(())
            } else {
                Err(sub.failed.join(", "))
            }
        })
        .and_then(|_| {
            if dst.exists() {
                std::fs::remove_dir_all(&dst).map_err(|e| format!("remove the fresh {rel}: {e}"))?;
            }
            rename_retrying(&temp, &dst).map_err(|e| e.to_string())
        });
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&temp);
    }
    t.files += sub.files;
    result
}

/// A new folder without the marker (a copy missing a must-have, or one start-up created after a
/// failed copy): complete it from the old folder (the lock held, the old WebView let go).
fn complete(old: &Path, new: &Path, copy: &dyn Fn(&Path, &Path) -> io::Result<u64>) -> Outcome {
    let pending = new.join(PENDING);
    let first_try = std::fs::read_to_string(&pending)
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok());
    let Some(first_try) = first_try else {
        if let Err(e) = std::fs::write(&pending, unix_now().to_string()) {
            return Outcome::Failed(format!("pending note: {e}"));
        }
        return complete(old, new, copy);
    };
    if unix_now().saturating_sub(first_try) > COMPLETE_WITHIN.as_secs() {
        return match write_marker(new, old) {
            Ok(()) => Outcome::GaveUp,
            Err(e) => Outcome::Failed(format!("marker: {e}")),
        };
    }
    if webview_held(new) {
        return Outcome::Busy(format!(
            "a running instance holds {}",
            new.join("EBWebView").display()
        ));
    }
    let mut t = Tally {
        files: 0,
        skipped: Vec::new(),
        failed: Vec::new(),
        copy,
    };
    copy_missing(old, new, Path::new(""), &mut t);
    if old.join(MUST_LOCAL_STORAGE).is_dir() {
        if let Err(e) = replace_whole(old, new, MUST_LOCAL_STORAGE, &mut t) {
            t.failed.push(format!("{MUST_LOCAL_STORAGE} ({e})"));
        }
    }
    if old.join(MUST_TOKEN).is_file() && !new.join(MUST_TOKEN).is_file() {
        t.failed.push(format!("{MUST_TOKEN} (missing)"));
    }
    let complete = !t.failed.iter().any(|f| is_must_have(f));
    if complete {
        if let Err(e) = write_marker(new, old) {
            return Outcome::Failed(format!("marker: {e}"));
        }
    }
    Outcome::Copied {
        files: t.files,
        skipped: t.skipped,
        failed: t.failed,
        complete,
    }
}

/// Migrate one location: `old` -> `new` (see the module comment for the rules).
pub(crate) fn migrate_location(old: &Path, new: &Path, opts: &Opts) -> Outcome {
    if !old.is_dir() {
        return Outcome::NothingOld;
    }
    if new.join(MARKER).is_file() {
        return Outcome::AlreadyThere;
    }
    if let Some(parent) = new.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            return Outcome::Failed(format!("{}: {e}", parent.display()));
        }
    }
    let _lock = match take_lock(new, opts.lock_wait) {
        Ok(l) => l,
        Err(e) => return Outcome::Busy(e),
    };
    // The start that held the lock may have finished it.
    if new.join(MARKER).is_file() {
        return Outcome::AlreadyThere;
    }
    // localStorage is not copied while the old build's WebView may still write it. Past the wait,
    // the copy goes on: a file it still holds fails, and the must-have rule keeps the copy open.
    let _ = wait_webview_free(old, opts.webview_wait);
    if new.exists() {
        return complete(old, new, opts.copy);
    }
    let mut outcome = fresh_copy(old, new, opts.waits.is_empty(), opts.copy);
    for (i, wait) in opts.waits.iter().enumerate() {
        if !matches!(outcome, Outcome::Failed(_)) || new.exists() {
            break;
        }
        std::thread::sleep(*wait);
        outcome = fresh_copy(old, new, i + 1 == opts.waits.len(), opts.copy);
    }
    outcome
}

/// The report line of one location (None = nothing worth a line).
pub(crate) fn report_line(old: &Path, new: &Path, outcome: &Outcome) -> Option<String> {
    let (o, n) = (old.display(), new.display());
    match outcome {
        Outcome::NothingOld | Outcome::AlreadyThere => None,
        Outcome::Copied {
            files,
            skipped,
            failed,
            complete,
        } => {
            let left_out = if skipped.is_empty() {
                "nothing".to_string()
            } else {
                skipped.join(", ")
            };
            let failed_part = if failed.is_empty() {
                String::new()
            } else {
                format!("; could not copy: {}", failed.join(", "))
            };
            let state = if *complete {
                "done".to_string()
            } else {
                "INCOMPLETE (a must-have is missing; a later start completes it)".to_string()
            };
            Some(format!(
                "identifier migration: copied {o} -> {n} ({files} file(s); left out: {left_out}{failed_part}); {state}; the old folder stays as a fallback"
            ))
        }
        Outcome::GaveUp => Some(format!(
            "identifier migration: FAILED to complete {n} from {o} within a day; marked done without the missing must-haves (the old folder is intact)"
        )),
        Outcome::Busy(why) => Some(format!("identifier migration: {o} -> {n} not now: {why}; a later start goes on")),
        Outcome::Failed(e) => Some(format!(
            "identifier migration: FAILED to copy {o} -> {n}: {e} (the old folder is intact; a later start tries again)"
        )),
    }
}

/// Migrate every location under `bases` to `new_id`, each from the newest of `old_ids` that has a
/// folder there (B590). Returns the report lines.
pub(crate) fn migrate_all(bases: &[PathBuf], old_ids: &[String], new_id: &str, opts: &Opts) -> Vec<String> {
    let mut lines = Vec::new();
    for base in bases {
        let Some(old) = source_for(base, old_ids) else {
            continue;
        };
        let new = base.join(new_id);
        let outcome = migrate_location(&old, &new, opts);
        lines.extend(report_line(&old, &new, &outcome));
    }
    lines
}

static REPORT: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Called first thing in `run()`, with the identifier this build runs under.
pub(crate) fn run_at_startup(identifier: &str) {
    let old_ids = old_identifiers_for(identifier);
    if old_ids.is_empty() {
        return;
    }
    let lines = migrate_all(&base_dirs(), &old_ids, identifier, &Opts::startup());
    if let Ok(mut r) = REPORT.lock() {
        r.extend(lines);
    }
}

/// Called from `setup`, once the logger is up: what `run_at_startup` did.
pub(crate) fn log_report() {
    let lines = REPORT
        .lock()
        .map(|mut r| std::mem::take(&mut *r))
        .unwrap_or_default();
    for line in lines {
        if line.contains("FAILED") || line.contains("INCOMPLETE") || line.contains("not now") {
            log::warn!("{line}");
        } else {
            log::info!("{line}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_root() -> PathBuf {
        let d = std::env::temp_dir().join(format!("lc-idmig-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn write(p: &Path, body: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, body).unwrap();
    }

    fn read(p: &Path) -> String {
        std::fs::read_to_string(p).unwrap()
    }

    const LS_FILE: &str = "EBWebView/Default/Local Storage/leveldb/000003.log";

    /// An old local-data folder as a Windows install has it.
    fn plant_old(old: &Path) {
        write(&old.join("agents-config.yaml"), "pty_host: host\n");
        write(&old.join(LS_FILE), "layout");
        write(&old.join("EBWebView/Default/Local Storage/leveldb/LOCK"), "");
        write(&old.join("EBWebView/lockfile"), "");
        write(&old.join("EBWebView/Default/Cache/Cache_Data/data_0"), "cache");
        write(&old.join("EBWebView/Default/Code Cache/js/index"), "cache");
        write(&old.join("logs/Coorbit.log"), "log");
        write(&old.join("session-host/token"), "tok");
        write(
            &old.join("session-host/logs/0f8fad5b-d9cb-469f-a165-70867728950e.log"),
            "host log",
        );
        write(&old.join("session-host/bin/v1-ab/claude-session-host.exe"), "exe");
        write(
            &old.join("session-host/plans/0f8fad5b.json"),
            "{\"token\":\"tok\"}",
        );
        write(&old.join("control-token-1436"), "secret");
    }

    fn quick<'a>(copy: &'a dyn Fn(&Path, &Path) -> io::Result<u64>) -> Opts<'a> {
        const WAITS: [Duration; 1] = [Duration::from_millis(1)];
        Opts {
            waits: &WAITS,
            webview_wait: Duration::from_millis(50),
            lock_wait: Duration::from_millis(200),
            copy,
        }
    }

    fn opts() -> Opts<'static> {
        quick(&fs_copy)
    }

    #[test]
    fn the_new_identifier_is_the_one_the_app_ships_with() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["identifier"], NEW_IDENTIFIER);
        let audit: serde_json::Value =
            serde_json::from_str(include_str!("../../e2e/audit-build.json")).unwrap();
        assert_eq!(audit["identifier"], format!("{NEW_IDENTIFIER}-audit"));
    }

    #[test]
    fn the_shipped_identity_and_its_audit_twin_inherit_the_old_folders_nothing_else_does() {
        // B590: a chain, newest first
        assert_eq!(
            old_identifiers_for(NEW_IDENTIFIER),
            vec![PREV_IDENTIFIER.to_string(), OLD_IDENTIFIER.to_string()]
        );
        assert_eq!(
            old_identifiers_for(&format!("{NEW_IDENTIFIER}-audit")),
            vec![
                format!("{PREV_IDENTIFIER}-audit"),
                format!("{OLD_IDENTIFIER}-audit")
            ]
        );
        // a Coorbit build (a rollback) still takes the first identifier's folders
        assert_eq!(
            old_identifiers_for(PREV_IDENTIFIER),
            vec![OLD_IDENTIFIER.to_string()]
        );
        assert!(old_identifiers_for(OLD_IDENTIFIER).is_empty());
        assert!(old_identifiers_for("com.example.fork").is_empty());
    }

    #[test]
    fn old_only_is_copied_whole_marked_done_and_the_old_folder_is_kept() {
        let root = mock_root();
        let (old, new) = (root.join("old.id"), root.join("new.id"));
        plant_old(&old);
        let outcome = migrate_location(&old, &new, &opts());
        let Outcome::Copied {
            files,
            skipped,
            failed,
            complete,
        } = &outcome
        else {
            panic!("expected a copy, got {outcome:?}");
        };
        assert!(*complete && failed.is_empty(), "{outcome:?}");
        assert_eq!(*files, 5, "config, localStorage, log, token, host log");
        assert!(new.join(MARKER).is_file(), "done = the marker");
        assert_eq!(read(&new.join("agents-config.yaml")), "pty_host: host\n");
        assert_eq!(read(&new.join(LS_FILE)), "layout");
        assert_eq!(read(&new.join("session-host/token")), "tok");
        assert!(new
            .join("session-host/logs/0f8fad5b-d9cb-469f-a165-70867728950e.log")
            .is_file());
        assert!(new.join("logs/Coorbit.log").is_file());
        for gone in [
            "EBWebView/lockfile",
            "EBWebView/Default/Local Storage/leveldb/LOCK",
            "EBWebView/Default/Cache",
            "EBWebView/Default/Code Cache",
            "session-host/bin",
            "session-host/plans",
            "control-token-1436",
        ] {
            assert!(!new.join(gone).exists(), "{gone} must not be copied");
            assert!(
                skipped.iter().any(|s| s == gone),
                "{gone} missing from {skipped:?}"
            );
        }
        assert_eq!(read(&old.join("agents-config.yaml")), "pty_host: host\n");
        assert!(old
            .join("session-host/bin/v1-ab/claude-session-host.exe")
            .is_file());
        assert!(old.join("control-token-1436").is_file());
        // No temp and no lock left behind.
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_marked_new_folder_is_never_touched() {
        let root = mock_root();
        let (old, new) = (root.join("old.id"), root.join("new.id"));
        plant_old(&old);
        write(&new.join("agents-config.yaml"), "newer\n");
        write(&new.join(MARKER), "");
        assert_eq!(migrate_location(&old, &new, &opts()), Outcome::AlreadyThere);
        assert_eq!(read(&new.join("agents-config.yaml")), "newer\n");
        assert!(!new.join("session-host").exists());
        assert_eq!(read(&old.join("agents-config.yaml")), "pty_host: host\n");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_new_folder_start_up_made_after_a_failed_copy_is_completed_not_taken_for_done() {
        let root = mock_root();
        let (old, new) = (root.join("old.id"), root.join("new.id"));
        plant_old(&old);
        // What a start after a failed copy leaves: the WebView's fresh profile, a log, a token file.
        write(&new.join(LS_FILE), "fresh default");
        write(&new.join("EBWebView/Default/Preferences"), "fresh");
        write(&new.join("logs/Coorbit.log"), "new log");
        write(&new.join("control-token-1436"), "new secret");
        let outcome = migrate_location(&old, &new, &opts());
        assert!(
            matches!(&outcome, Outcome::Copied { complete: true, .. }),
            "{outcome:?}"
        );
        assert_eq!(
            read(&new.join(LS_FILE)),
            "layout",
            "the must-have comes from the old folder"
        );
        assert_eq!(
            read(&new.join("agents-config.yaml")),
            "pty_host: host\n",
            "what was missing is copied"
        );
        assert_eq!(read(&new.join("session-host/token")), "tok");
        assert_eq!(
            read(&new.join("logs/Coorbit.log")),
            "new log",
            "nothing present is overwritten"
        );
        assert_eq!(read(&new.join("control-token-1436")), "new secret");
        assert!(
            new.join("EBWebView/Default/Preferences").is_file(),
            "the profile is not merged"
        );
        assert!(new.join(MARKER).is_file() && !new.join(PENDING).exists());
        assert_eq!(migrate_location(&old, &new, &opts()), Outcome::AlreadyThere);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_must_have_that_cannot_be_read_leaves_the_copy_open_and_a_later_start_completes_it() {
        let root = mock_root();
        let (old, new) = (root.join("old.id"), root.join("new.id"));
        plant_old(&old);
        // The old WebView still holds its localStorage on every attempt of this start.
        let locked = |from: &Path, to: &Path| {
            if from.to_string_lossy().contains("Local Storage") {
                Err(io::Error::from_raw_os_error(32))
            } else {
                std::fs::copy(from, to)
            }
        };
        let outcome = migrate_location(&old, &new, &quick(&locked));
        let Outcome::Copied { complete, failed, .. } = &outcome else {
            panic!("the last attempt is best-effort, got {outcome:?}");
        };
        assert!(!complete);
        assert!(
            failed.iter().any(|f| f.starts_with(MUST_LOCAL_STORAGE)),
            "{failed:?}"
        );
        assert!(report_line(&old, &new, &outcome).unwrap().contains("INCOMPLETE"));
        assert!(new.join(PENDING).is_file() && !new.join(MARKER).exists());
        assert_eq!(
            read(&new.join("agents-config.yaml")),
            "pty_host: host\n",
            "the rest is in place"
        );
        // Start-up then makes a fresh profile; the next start (the WebView gone) completes it.
        write(&new.join(LS_FILE), "fresh default");
        let outcome = migrate_location(&old, &new, &opts());
        assert!(
            matches!(&outcome, Outcome::Copied { complete: true, .. }),
            "{outcome:?}"
        );
        assert_eq!(read(&new.join(LS_FILE)), "layout");
        assert!(new.join(MARKER).is_file() && !new.join(PENDING).exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn after_a_day_the_must_haves_are_no_longer_taken_from_the_old_snapshot() {
        let root = mock_root();
        let (old, new) = (root.join("old.id"), root.join("new.id"));
        plant_old(&old);
        write(&new.join(LS_FILE), "a day of new use");
        let day_ago = unix_now() - COMPLETE_WITHIN.as_secs() - 60;
        write(&new.join(PENDING), &day_ago.to_string());
        let outcome = migrate_location(&old, &new, &opts());
        assert_eq!(outcome, Outcome::GaveUp);
        assert!(report_line(&old, &new, &outcome).unwrap().contains("FAILED"));
        assert_eq!(read(&new.join(LS_FILE)), "a day of new use");
        assert!(new.join(MARKER).is_file());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_file_that_vanishes_mid_copy_is_skipped_and_one_that_stays_locked_is_listed() {
        let root = mock_root();
        let (old, new) = (root.join("old.id"), root.join("new.id"));
        plant_old(&old);
        let flaky = |from: &Path, to: &Path| {
            let name = from.file_name().unwrap().to_string_lossy().into_owned();
            match name.as_str() {
                "Coorbit.log" => Err(io::Error::from(io::ErrorKind::NotFound)),
                "agents-config.yaml" => Err(io::Error::from_raw_os_error(32)),
                _ => std::fs::copy(from, to),
            }
        };
        let outcome = migrate_location(&old, &new, &quick(&flaky));
        let Outcome::Copied {
            skipped,
            failed,
            complete,
            ..
        } = &outcome
        else {
            panic!("{outcome:?}");
        };
        assert!(
            skipped.iter().any(|s| s == "logs/Coorbit.log (vanished)"),
            "{skipped:?}"
        );
        assert_eq!(failed.len(), 1, "{failed:?}");
        assert!(failed[0].starts_with("agents-config.yaml"));
        assert!(*complete, "neither is a must-have");
        assert!(report_line(&old, &new, &outcome)
            .unwrap()
            .contains("could not copy: agents-config.yaml"));
        assert_eq!(read(&new.join(LS_FILE)), "layout");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn two_starts_at_once_give_one_whole_copy() {
        let root = mock_root();
        let (old, new) = (root.join("old.id"), root.join("new.id"));
        plant_old(&old);
        for i in 0..200 {
            write(&old.join(format!("bulk/{i}.txt")), "x");
        }
        let slow = |from: &Path, to: &Path| {
            std::thread::sleep(Duration::from_micros(300));
            std::fs::copy(from, to)
        };
        let outcomes: Vec<Outcome> = std::thread::scope(|s| {
            let a = s.spawn(|| {
                let o = Opts {
                    lock_wait: Duration::from_secs(30),
                    ..quick(&slow)
                };
                migrate_location(&old, &new, &o)
            });
            let b = s.spawn(|| {
                let o = Opts {
                    lock_wait: Duration::from_secs(30),
                    ..quick(&slow)
                };
                migrate_location(&old, &new, &o)
            });
            vec![a.join().unwrap(), b.join().unwrap()]
        });
        let copies = outcomes
            .iter()
            .filter(|o| matches!(o, Outcome::Copied { complete: true, .. }))
            .count();
        assert_eq!(copies, 1, "{outcomes:?}");
        assert!(outcomes.contains(&Outcome::AlreadyThere), "{outcomes:?}");
        assert_eq!(std::fs::read_dir(new.join("bulk")).unwrap().count(), 200);
        assert!(new.join(MARKER).is_file());
        assert_eq!(
            std::fs::read_dir(&root).unwrap().count(),
            2,
            "no temp, no lock left"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_live_lock_is_waited_for_and_its_temp_left_alone_a_stale_one_is_taken_over() {
        let root = mock_root();
        let (old, new) = (root.join("old.id"), root.join("new.id"));
        plant_old(&old);
        let lock = root.join("new.id.migration-lock");
        let live_temp = root.join("new.id.migrating-4242");
        write(&lock, "4242");
        write(&live_temp.join("agents-config.yaml"), "half");
        let outcome = migrate_location(&old, &new, &opts());
        assert!(matches!(outcome, Outcome::Busy(_)), "{outcome:?}");
        assert!(live_temp.is_dir(), "another start's live temp is never deleted");
        assert!(!new.exists());
        // The same lock, from a start that crashed long ago.
        let f = std::fs::File::options().write(true).open(&lock).unwrap();
        f.set_modified(SystemTime::now() - STALE_LOCK - Duration::from_secs(60))
            .unwrap();
        drop(f);
        let outcome = migrate_location(&old, &new, &opts());
        assert!(
            matches!(&outcome, Outcome::Copied { complete: true, .. }),
            "{outcome:?}"
        );
        assert!(!live_temp.exists() && !lock.exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_copy_cut_off_midway_is_never_taken_for_done_and_is_redone() {
        let root = mock_root();
        let (old, new) = (root.join("old.id"), root.join("new.id"));
        plant_old(&old);
        let stale = root.join("new.id.migrating-999999");
        write(&stale.join("agents-config.yaml"), "pty_host: host\n");
        let outcome = migrate_location(&old, &new, &opts());
        assert!(
            matches!(
                outcome,
                Outcome::Copied {
                    files: 5,
                    complete: true,
                    ..
                }
            ),
            "{outcome:?}"
        );
        assert_eq!(read(&new.join(LS_FILE)), "layout");
        assert!(!stale.exists(), "the stale temp is cleared");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn the_copy_waits_for_the_old_webview_to_let_go() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = mock_root();
        let (old, new) = (root.join("old.id"), root.join("new.id"));
        plant_old(&old);
        // Held as the WebView2 browser process holds it: no sharing.
        let held = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(old.join("EBWebView/lockfile"))
            .unwrap();
        assert!(webview_held(&old));
        let released = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(600));
            let at = Instant::now();
            drop(held);
            at
        });
        let o = Opts {
            webview_wait: Duration::from_secs(10),
            ..opts()
        };
        let outcome = migrate_location(&old, &new, &o);
        let copied_at = Instant::now();
        let released_at = released.join().unwrap();
        assert!(copied_at >= released_at, "copied only after the WebView let go");
        assert!(
            matches!(&outcome, Outcome::Copied { complete: true, .. }),
            "{outcome:?}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn nothing_old_means_nothing_happens() {
        let root = mock_root();
        let (old, new) = (root.join("old.id"), root.join("new.id"));
        assert_eq!(migrate_location(&old, &new, &opts()), Outcome::NothingOld);
        assert!(!new.exists());
        assert_eq!(
            migrate_all(
                std::slice::from_ref(&root),
                &["old.id".to_string()],
                "new.id",
                &opts()
            ),
            Vec::<String>::new()
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn every_base_is_migrated_and_reported_and_a_second_start_is_silent() {
        let roaming = mock_root();
        let local = mock_root();
        write(&roaming.join("old.id/agents-config.yaml"), "x");
        plant_old(&local.join("old.id"));
        let bases = vec![roaming.clone(), local.clone()];
        let lines = migrate_all(&bases, &["old.id".to_string()], "new.id", &opts());
        assert_eq!(lines.len(), 2, "{lines:?}");
        assert!(lines
            .iter()
            .all(|l| l.contains("copied") && l.contains("done") && l.contains("fallback")));
        assert!(roaming.join("new.id/agents-config.yaml").is_file());
        assert!(local.join("new.id/session-host/token").is_file());
        assert!(migrate_all(&bases, &["old.id".to_string()], "new.id", &opts()).is_empty());
        let _ = std::fs::remove_dir_all(&roaming);
        let _ = std::fs::remove_dir_all(&local);
    }

    // B590: the second hop. The newest older folder wins per base (whole folders, never a merge of
    // two generations), and its own marker from the first hop is never copied as the new one's.
    #[test]
    fn b590_the_chain_takes_the_newest_older_folder_per_base() {
        let both = mock_root();
        let only_first = mock_root();
        plant_old(&both.join("prev.id"));
        write(&both.join("prev.id/agents-config.yaml"), "prev");
        write(&both.join(format!("prev.id/{MARKER}")), "copied from old.id\n");
        write(&both.join("old.id/agents-config.yaml"), "old");
        write(&only_first.join("old.id/agents-config.yaml"), "old");
        let olds = ["prev.id".to_string(), "old.id".to_string()];
        assert_eq!(source_for(&both, &olds), Some(both.join("prev.id")));
        assert_eq!(source_for(&only_first, &olds), Some(only_first.join("old.id")));
        // review: an unfinished newer folder (no marker) does not beat an older one with the data;
        // alone, it is the source
        let unfinished = mock_root();
        write(&unfinished.join("prev.id/logs/x.log"), "start-up made it");
        write(&unfinished.join("old.id/agents-config.yaml"), "old");
        assert_eq!(source_for(&unfinished, &olds), Some(unfinished.join("old.id")));
        let _ = std::fs::remove_dir_all(unfinished.join("old.id"));
        assert_eq!(source_for(&unfinished, &olds), Some(unfinished.join("prev.id")));
        let _ = std::fs::remove_dir_all(&unfinished);
        let lines = migrate_all(&[both.clone(), only_first.clone()], &olds, "new.id", &opts());
        assert_eq!(lines.len(), 2, "{lines:?}");
        assert_eq!(
            std::fs::read_to_string(both.join("new.id/agents-config.yaml")).unwrap(),
            "prev"
        );
        assert_eq!(
            std::fs::read_to_string(only_first.join("new.id/agents-config.yaml")).unwrap(),
            "old"
        );
        // the new folder's marker is its own (written last), not the first hop's
        let marker = std::fs::read_to_string(both.join(format!("new.id/{MARKER}"))).unwrap();
        assert!(marker.contains("prev.id"), "{marker}");
        assert!(both.join("new.id/session-host/token").is_file());
        // the older folders stay as they were (the fallback for a rollback)
        assert!(both.join("prev.id/agents-config.yaml").is_file() && both.join("old.id").is_dir());
        assert!(migrate_all(&[both.clone(), only_first.clone()], &olds, "new.id", &opts()).is_empty());
        let _ = std::fs::remove_dir_all(&both);
        let _ = std::fs::remove_dir_all(&only_first);
    }

    #[test]
    fn a_failed_copy_leaves_no_new_folder_and_says_so() {
        let root = mock_root();
        let old = root.join("old.id");
        write(&old.join("a"), "a");
        // The new folder's parent is a FILE: neither the lock nor the temp can be made.
        let blocker = root.join("blocker");
        write(&blocker, "file");
        let new = blocker.join("new.id");
        let outcome = migrate_location(&old, &new, &opts());
        assert!(
            matches!(outcome, Outcome::Failed(_) | Outcome::Busy(_)),
            "{outcome:?}"
        );
        assert!(report_line(&old, &new, &outcome).is_some());
        assert!(old.join("a").is_file());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn what_is_skipped_and_what_is_a_must_have() {
        assert!(is_skipped(Path::new("session-host/bin"), true));
        assert!(
            is_skipped(Path::new("session-host/plans"), true),
            "plans carry the token"
        );
        assert!(!is_skipped(Path::new("session-host/logs"), true));
        assert!(
            !is_skipped(Path::new("bin"), true),
            "only the session host's exe copies"
        );
        assert!(is_skipped(Path::new("EBWebView/Default/Code Cache"), true));
        assert!(is_skipped(Path::new("EBWebView/GrShaderCache"), true));
        assert!(
            !is_skipped(Path::new("Cache"), true),
            "a cache name outside the WebView is data"
        );
        assert!(!is_skipped(Path::new("EBWebView/Default/Local Storage"), true));
        assert!(is_skipped(Path::new("EBWebView/lockfile"), false));
        assert!(is_skipped(Path::new("control-token-1436"), false));
        assert!(!is_skipped(Path::new("projects-root.txt"), false));
        assert!(
            !is_skipped(Path::new("session-host/token"), false),
            "hosts of the old build re-attach with it"
        );
        assert!(is_must_have("session-host/token (os error 32)"));
        assert!(is_must_have(
            "EBWebView/Default/Local Storage/leveldb/000003.log (os error 32)"
        ));
        assert!(
            is_must_have("EBWebView/Default (Access is denied)"),
            "a folder holding one"
        );
        assert!(!is_must_have("EBWebView/Default/Preferences (os error 32)"));
        assert!(!is_must_have("agents-config.yaml (os error 32)"));
    }
}
