//! B430 (owner pick 2026-11-02, docs/redesign/b430/SPEC.md): what THIS session changed - the file
//! set of the Changes view and each file's before / after text.
//!
//! ## What Claude Code 2.1.316 keeps (measured 2026-11-02 on a throwaway session in a mock folder)
//!
//! - `~/.claude/file-history/<session-id>/` holds the `/rewind` backups, one plain copy per file
//!   version, named `<h>@v<N>` where `<h>` = the first 16 hex digits of SHA-256 over the file's
//!   ABSOLUTE path as Claude Code spells it (the working dir joined with the relative key, native
//!   separators; on Windows `C:\...`).
//! - `@v1` is written the moment the session FIRST touches a file (Edit / Write / MultiEdit /
//!   NotebookEdit) and holds the content from before that touch. A file the session CREATED has
//!   no `@v1` (nothing existed to back up). The current turn's touches are on disk at once, but
//!   the transcript says nothing about them until the next message.
//! - At each of his messages Claude Code appends a `{"type":"file-history-snapshot", "messageId":
//!   <that user record's uuid>, "snapshot": {"trackedFileBackups": {<key>: {"backupFileName":
//!   "<h>@vN" | null, "version": N, "backupTime", "realParentDir"}}}, "isSnapshotUpdate": false}`
//!   record right after the user record. `<key>` is relative to the working dir when the file is
//!   inside it, absolute otherwise; `vN` (N >= 2) is the file as it was at that message (a version
//!   is reused while the file does not change); `backupFileName: null` = the file did not exist at
//!   that message (created later, or deleted). v1 never appears in a snapshot.
//! - `claude -p` writes no backups unless `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=true`; an
//!   interactive session (what the launcher runs) writes them by default.
//!
//! ## What this module answers
//!
//! - The file set: every path the transcript's file tools named, plus every snapshot key, kept
//!   only when it resolves INSIDE the session's working dir (anything else is refused / counted).
//! - "session" scope: before = `@v1` (absent = created); after = the file on disk now (absent =
//!   deleted). "turn" scope: the files the calls since the last snapshot (= his last message)
//!   touched; before = that snapshot's version (null = absent), or `@v1` for a file first touched
//!   in this turn. `isSnapshotUpdate: true` records never mark a turn boundary. No backups at all
//!   (checkpointing off, an older session, a session that only created files): before = the copy
//!   in the commit HEAD was when the work began (B472; one `git cat-file --batch` for the whole
//!   list), labelled `git`; not in that commit = created.
//!
//! ## Trust (review 2026-11-02)
//!
//! - The working dir the webview passes is only a lookup key: it must not be a network / device
//!   path, and it must match the transcript's own `cwd` record (normalised, or the same real
//!   folder). Stems and relative paths are computed against Claude Code's OWN spelling of the cwd
//!   (a symlink, a junction or macOS `/private/tmp` hash differently).
//! - A snapshot's `backupFileName` is used only when it reads `^[0-9a-f]{16}@v\d+$`.
//! - Inside / outside is decided component by component (case-insensitively on Windows and macOS).
//!
//! ## Cost
//!
//! - Each transcript is read incrementally: the filter keeps its byte offset and reads only what
//!   was appended since (a turn end re-reads one turn, not the session).
//! - Each file's result is cached by (its "before" backup, the file's size + mtime now); the line
//!   diff that counts it is the same one that draws it (`diff_ops`, Myers), so the list and the
//!   diff agree. A drawn diff is capped at `MAX_ROWS` rows.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

/// A side larger than this is not read into the view.
pub const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// A drawn diff stops after this many rows ("N more lines - open the file").
pub const MAX_ROWS: usize = 2000;
/// Context lines around a change in a drawn hunk.
const CONTEXT: usize = 3;
/// Beyond this many edits the middle counts (and draws) as all removed + all added.
const MAX_D: usize = 2000;

const FILE_TOOLS: &[&str] = &["Edit", "Write", "MultiEdit", "NotebookEdit"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Session,
    Turn,
}

/// One file of the list.
#[derive(Debug, Serialize, PartialEq, Clone)]
pub struct ChangedFile {
    /// Relative to the working dir, `/` separators.
    pub path: String,
    /// "A" created, "M" modified, "D" deleted.
    pub status: String,
    pub added: u32,
    pub removed: u32,
    pub too_large: bool,
    pub binary: bool,
    /// Where "before" came from: "backup" (Claude Code's file history), "git" (HEAD), "none" (created).
    pub before_source: String,
    /// Other open sessions whose own calls also wrote this file (their display names).
    pub also_changed_by: Vec<String>,
    /// B498: a file outside the working dir - the folder it is listed under (its repository, else
    /// its own folder); `path` is then absolute (`/` separators). None = inside the working dir.
    pub root: Option<String>,
}

#[derive(Debug, Serialize, PartialEq, Clone, Default)]
pub struct SessionChanges {
    pub files: Vec<ChangedFile>,
    /// The first touch (session) or his last message (turn), as the transcript stamps it.
    pub since: Option<String>,
    /// false = no `/rewind` backups for this session; "before" is git's HEAD.
    pub has_backups: bool,
    /// Paths the session named outside its working dir that are NOT listed (B498: a file outside is
    /// listed once Claude Code itself tracked it; a network path, a temp file or a mere attempt is not).
    pub outside: u32,
    pub reason: Option<String>,
    /// B479: the folder the paths are relative to (a subagent's worktree when it has one).
    pub cwd: Option<String>,
    /// B608: changed files of the folder this list does not have (Bash, git, other apps); main session only.
    pub unseen: Option<crate::changes_unseen::Unseen>,
}

/// One drawn row: the NewDiffBox's `DiffRow`.
#[derive(Debug, Serialize, PartialEq, Clone)]
pub struct DiffRow {
    /// "ctx" | "add" | "del"
    pub t: &'static str,
    pub old: Option<u32>,
    pub new: Option<u32>,
    pub text: String,
}

/// One file's diff, drawn from the same line diff that counted it in the list.
#[derive(Debug, Serialize, PartialEq, Clone)]
pub struct ChangeFileDiff {
    pub path: String,
    pub status: String,
    /// Hunks with `CONTEXT` lines around each change, numbered with the file's own lines.
    pub hunks: Vec<Vec<DiffRow>>,
    pub added: u32,
    pub removed: u32,
    /// Rows past `MAX_ROWS` that were not sent.
    pub more_rows: u32,
    pub too_large: bool,
    pub binary: bool,
    pub before_source: String,
}

/// Another open session, for "also changed by".
#[derive(Debug, Deserialize, Clone)]
pub struct OtherSession {
    pub working_dir: String,
    pub uuid: String,
    pub name: String,
}

mod transcript;
pub(crate) use transcript::*;

// ------------------------------------------------------------------------------------------------
// Paths.

/// The absolute path Claude Code would write for `p` (a key or a call's path), lexically normalised.
fn absolute(p: &str, cwd: &Path) -> PathBuf {
    let path = Path::new(p);
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        cwd.join(path)
    };
    let norm = crate::path::normalize_lexically(&joined);
    if cfg!(windows) {
        PathBuf::from(norm.to_string_lossy().replace('/', "\\"))
    } else {
        norm
    }
}

const FOLD_CASE: bool = cfg!(windows) || cfg!(target_os = "macos");

fn comp_key(c: &Component) -> String {
    let s = c.as_os_str().to_string_lossy().replace('\\', "/");
    if FOLD_CASE {
        s.to_lowercase()
    } else {
        s
    }
}

/// A comparable key for a whole path (component by component).
fn cmp_key(p: &Path) -> String {
    p.components()
        .filter(|c| !matches!(c, Component::CurDir))
        .map(|c| comp_key(&c))
        .collect::<Vec<_>>()
        .join("/")
}

/// `abs` relative to `cwd` (`/` separators), or None when it is not inside. Compared component by
/// component; the remainder keeps its own spelling.
pub fn rel_inside(abs: &Path, cwd: &Path) -> Option<String> {
    let a: Vec<Component> = abs
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();
    let c: Vec<Component> = cwd
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();
    if a.len() <= c.len() {
        return None;
    }
    for (x, y) in a.iter().zip(c.iter()) {
        if comp_key(x) != comp_key(y) {
            return None;
        }
    }
    let mut parts = Vec::new();
    for x in &a[c.len()..] {
        match x {
            Component::Normal(s) => parts.push(s.to_string_lossy().into_owned()),
            _ => return None,
        }
    }
    Some(parts.join("/"))
}

/// The same folder: equal component by component, or the same real path (a symlink, a junction).
fn same_dir(a: &Path, b: &Path) -> bool {
    let na = crate::path::normalize_lexically(a);
    let nb = crate::path::normalize_lexically(b);
    if cmp_key(&na) == cmp_key(&nb) {
        return true;
    }
    match (std::fs::canonicalize(&na), std::fs::canonicalize(&nb)) {
        (Ok(x), Ok(y)) => cmp_key(&x) == cmp_key(&y),
        _ => false,
    }
}

/// The working dir to compute with: Claude Code's own spelling, once the passed one is checked.
fn session_cwd(passed: &str, t: &Touches) -> Result<PathBuf, String> {
    crate::path::refuse_remote_path(passed)?;
    match &t.cwd {
        Some(c) => {
            crate::path::refuse_remote_path(c)?;
            if same_dir(Path::new(passed), Path::new(c)) {
                Ok(PathBuf::from(c))
            } else {
                Err("the working dir does not match the session's transcript".into())
            }
        }
        None => Ok(PathBuf::from(passed)),
    }
}

/// The backup name stem Claude Code uses for a file: sha256(absolute path)[..16].
pub fn backup_stem(abs: &Path) -> String {
    use sha2::{Digest, Sha256};
    let d = Sha256::digest(abs.to_string_lossy().as_bytes());
    d.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

// ------------------------------------------------------------------------------------------------
// One side of a file, bounded.

#[derive(Debug, Clone, PartialEq)]
enum Side {
    Absent,
    Text(String),
    TooLarge,
    Binary,
}

fn read_side(p: &Path) -> Side {
    match std::fs::metadata(p) {
        Ok(m) if m.is_file() => {
            if m.len() > MAX_FILE_BYTES {
                return Side::TooLarge;
            }
            match std::fs::read(p) {
                Ok(b) => bytes_side(b),
                Err(_) => Side::Absent,
            }
        }
        _ => Side::Absent,
    }
}

fn bytes_side(b: Vec<u8>) -> Side {
    if b.len() as u64 > MAX_FILE_BYTES {
        return Side::TooLarge;
    }
    if b.contains(&0) {
        return Side::Binary;
    }
    Side::Text(String::from_utf8_lossy(&b).into_owned())
}

/// A transcript stamp as `git rev-list`'s `--before`, to the second; None for anything else.
fn before_arg(stamp: &str) -> Option<String> {
    let whole = stamp.split('.').next().unwrap_or(stamp).trim_end_matches('Z');
    let shaped = whole.len() == 19
        && whole.as_bytes()[10] == b'T'
        && whole
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, '-' | ':' | 'T'));
    shaped.then(|| format!("--before={whole}Z"))
}

/// B472: what "before" means without backups: the commit HEAD was when the work began, so work the
/// session committed still counts (a session that only created files has no history folder, so its
/// committed files read as no change against HEAD). None = no commit that old: nothing existed. A
/// stamp git cannot use, or no git, keeps HEAD.
pub(crate) fn git_base(cwd: &Path, since: Option<&str>) -> Option<String> {
    let head = Some("HEAD".to_string());
    let Some(before) = since.and_then(before_arg) else {
        return head;
    };
    // B702: bounded like every local git read
    match crate::git_cmds::git_out(cwd, &["rev-list", "-1", &before, "HEAD"]) {
        Ok(o) if o.status.success() => {
            let rev = String::from_utf8_lossy(&o.stdout).trim().to_string();
            (!rev.is_empty()).then_some(rev)
        }
        _ => head,
    }
}

/// `base`'s copies of `rels` (relative to `cwd`) in ONE `git cat-file --batch` (windowless, bounded).
/// A path git does not have is absent from the map, and so is every path with no `base`.
fn git_sides(cwd: &Path, base: Option<&str>, rels: &[String]) -> HashMap<String, Side> {
    let mut out = HashMap::new();
    let Some(base) = base.filter(|_| !rels.is_empty()) else {
        return out;
    };
    let mut cmd = crate::git_command();
    cmd.args(["cat-file", "--batch"])
        .current_dir(cwd)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    let Ok(mut child) = cmd.spawn() else {
        return out;
    };
    let input: String = rels.iter().map(|r| format!("{base}:./{r}\n")).collect();
    if let Some(mut stdin) = child.stdin.take() {
        std::thread::spawn(move || {
            let _ = stdin.write_all(input.as_bytes());
        });
    }
    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill();
        return out;
    };
    let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stdout.read_to_end(&mut bytes);
        let _ = tx.send(bytes);
    });
    let bytes = match rx.recv_timeout(std::time::Duration::from_secs(10)) {
        Ok(b) => b,
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            return out;
        }
    };
    let _ = child.wait();
    // "<sha> blob <size>\n<content>\n" or "<name> missing\n", in the order asked
    let mut pos = 0usize;
    for rel in rels {
        let Some(nl) = bytes[pos..].iter().position(|b| *b == b'\n') else {
            break;
        };
        let header = String::from_utf8_lossy(&bytes[pos..pos + nl]).into_owned();
        pos += nl + 1;
        let parts: Vec<&str> = header.split(' ').collect();
        if parts.len() == 3 {
            let Ok(size) = parts[2].parse::<usize>() else {
                break;
            };
            if pos + size > bytes.len() {
                break;
            }
            if parts[1] == "blob" {
                out.insert(rel.clone(), bytes_side(bytes[pos..pos + size].to_vec()));
            }
            pos += size + 1;
        }
    }
    out
}

// ------------------------------------------------------------------------------------------------
// The plan: which files, and where each one's "before" is.

#[derive(Debug, Clone, PartialEq)]
enum Before {
    /// A backup file in the session's file-history folder.
    Backup(PathBuf),
    /// Did not exist.
    Absent,
    /// No backups: git HEAD (or absent when git has no copy).
    Git,
    /// B479: the file as a subagent's first call found it (its transcript's `originalFile`).
    Original(std::sync::Arc<str>),
}

#[derive(Debug, Clone)]
struct Planned {
    rel: String,
    abs: PathBuf,
    before: Before,
    /// B498: Some(folder) for a file outside the working dir.
    root: Option<PathBuf>,
}

/// B498: the folder an outside file is listed under: the nearest folder holding `.git` (a
/// repository or a worktree), else the file's own folder.
fn outside_root(abs: &Path) -> PathBuf {
    let own = abs.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut dir = abs.parent();
    while let Some(d) = dir {
        if d.join(".git").exists() {
            return d.to_path_buf();
        }
        dir = d.parent();
    }
    own
}

/// B498 security review: an outside file's "before" must come from a backup file that exists in
/// Claude Code's file history (the transcript cannot forge one); a file it CREATED (no backup) is
/// listed only inside a repository - a forged snapshot key naming `~/.ssh/...` with no backup would
/// otherwise show the whole file as "added". No git base (its repository is not this one), no
/// subagent `originalFile` (transcript text). An inside file is always kept.
fn outside_before_proven(f: &Planned) -> bool {
    let Some(root) = &f.root else {
        return true;
    };
    match &f.before {
        Before::Backup(b) => b.is_file(),
        Before::Absent => root.join(".git").exists(),
        Before::Git | Before::Original(_) => false,
    }
}

/// B498 (owner pick A, 2026-11-09): a file outside the working dir is listed only when Claude Code
/// itself tracked it - a snapshot key, or its first backup on disk - so a call that was declined or
/// failed (a path a model merely tried, `~/.ssh/...`) never puts a file's text on screen. Never a
/// network / device path (B273), never Claude Code's scratchpad (`<temp>/claude/...`, scratch work).
fn outside_listed(abs: &Path, tracked: &HashSet<String>, history: Option<&Path>) -> bool {
    let shown = abs.to_string_lossy();
    if crate::path::refuse_remote_path(&shown).is_err() || !abs.is_absolute() {
        return false;
    }
    // the scratchpad by its lexical and its real spelling (an 8.3 TEMP, a symlinked /tmp)
    let scratch = std::env::temp_dir().join("claude");
    let real = std::fs::canonicalize(&scratch).ok();
    let abs_real = std::fs::canonicalize(abs).ok();
    if rel_inside(abs, &crate::path::normalize_lexically(&scratch)).is_some()
        || matches!((&abs_real, &real), (Some(a), Some(s)) if rel_inside(a, s).is_some())
    {
        return false;
    }
    if tracked.contains(&cmp_key(abs)) {
        return true;
    }
    history.is_some_and(|h| h.join(format!("{}@v1", backup_stem(abs))).is_file())
}

struct Plan {
    files: Vec<Planned>,
    since: Option<String>,
    has_backups: bool,
    outside: u32,
}

fn plan(t: &Touches, cwd: &Path, history: Option<&Path>, scope: Scope) -> Plan {
    let has_backups = history.map(|h| h.is_dir()).unwrap_or(false);
    // The stem of each file, from the snapshots (exact) or computed from its absolute path.
    let mut stems: HashMap<String, String> = HashMap::new();
    for s in &t.snapshots {
        for (k, v) in &s.tracked {
            if let Some((stem, _)) = v.as_deref().and_then(|n| n.split_once('@')) {
                stems.insert(cmp_key(&absolute(k, cwd)), stem.to_string());
            }
        }
    }
    // B479: what a subagent's calls found, by the same key as the files
    let mut originals: HashMap<String, Option<std::sync::Arc<str>>> = HashMap::new();
    for (path, found) in t.originals.iter().flat_map(|m| m.values()) {
        if let Some(found) = found {
            originals
                .entry(cmp_key(&absolute(path, cwd)))
                .or_insert_with(|| found.clone());
        }
    }
    // the last REAL snapshot (one per typed message) marks the turn; an update does not
    let last_snap = t.snapshots.iter().rev().find(|s| !s.update);
    let boundary = last_snap
        .map(|s| (s.line, s.ts.clone()))
        .or_else(|| t.last_human.clone());
    let mut order: Vec<(String, PathBuf, Option<PathBuf>)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut outside = 0u32;
    let mut since: Option<String> = None;
    // B498: every file Claude Code tracked, by comparable key
    let tracked: HashSet<String> = t
        .snapshots
        .iter()
        .flat_map(|s| s.tracked.keys())
        .map(|k| cmp_key(&absolute(k, cwd)))
        .collect();
    let mut add = |p: &str, ts: &Option<String>, order: &mut Vec<(String, PathBuf, Option<PathBuf>)>| {
        let abs = absolute(p, cwd);
        if !seen.insert(cmp_key(&abs)) {
            return;
        }
        let (rel, root) = match rel_inside(&abs, cwd) {
            Some(rel) => (rel, None),
            None if outside_listed(&abs, &tracked, history) => {
                (abs.to_string_lossy().replace('\\', "/"), Some(outside_root(&abs)))
            }
            None => {
                outside += 1;
                return;
            }
        };
        if since.is_none() {
            since = ts.clone();
        }
        order.push((rel, abs, root));
    };
    match scope {
        Scope::Session => {
            // snapshot keys and calls in transcript order (keys cover subagents' edits too)
            let mut events: Vec<(usize, &str, &Option<String>)> = Vec::new();
            for s in &t.snapshots {
                for k in s.tracked.keys() {
                    events.push((s.line, k.as_str(), &s.ts));
                }
            }
            for c in &t.calls {
                events.push((c.line, c.path.as_str(), &c.ts));
            }
            events.sort_by_key(|e| e.0);
            for (_, p, ts) in events {
                add(p, ts, &mut order);
            }
        }
        Scope::Turn => {
            let from = boundary.as_ref().map(|b| b.0).unwrap_or(0);
            for c in t.calls.iter().filter(|c| c.line > from) {
                add(&c.path, &c.ts, &mut order);
            }
            since = boundary.as_ref().and_then(|b| b.1.clone());
        }
    }
    let turn_map: Option<HashMap<String, Option<String>>> = match scope {
        Scope::Turn => last_snap.map(|s| {
            s.tracked
                .iter()
                .map(|(k, v)| (cmp_key(&absolute(k, cwd)), v.clone()))
                .collect()
        }),
        Scope::Session => None,
    };
    let files = order
        .into_iter()
        .map(|(rel, abs, root)| {
            let key = cmp_key(&abs);
            let before = match (originals.get(&key), has_backups, history) {
                (Some(Some(text)), _, _) => Before::Original(text.clone()),
                (Some(None), _, _) => Before::Absent,
                (None, true, Some(h)) => match turn_map.as_ref().and_then(|m| m.get(&key)) {
                    Some(None) => Before::Absent,
                    Some(Some(name)) => Before::Backup(h.join(name)),
                    None => {
                        let stem = stems.get(&key).cloned().unwrap_or_else(|| backup_stem(&abs));
                        let v1 = h.join(format!("{stem}@v1"));
                        if v1.is_file() {
                            Before::Backup(v1)
                        } else {
                            Before::Absent
                        }
                    }
                },
                _ => Before::Git,
            };
            Planned {
                rel,
                abs,
                before,
                root,
            }
        })
        .collect::<Vec<Planned>>();
    let (files, unproven): (Vec<Planned>, Vec<Planned>) = files.into_iter().partition(outside_before_proven);
    let outside = outside + unproven.len() as u32;
    Plan {
        files,
        since,
        has_backups,
        outside,
    }
}

mod diff;
pub(crate) use diff::*;

// ------------------------------------------------------------------------------------------------
// Each file's result, cached by its "before" backup and the file as it is now.

#[derive(Debug, Clone)]
struct Counted {
    status: &'static str,
    added: u32,
    removed: u32,
    too_large: bool,
    binary: bool,
}

type FileKey = (PathBuf, PathBuf, Option<u64>, Option<SystemTime>);
fn counted_cache() -> &'static Mutex<HashMap<FileKey, Option<Counted>>> {
    static C: OnceLock<Mutex<HashMap<FileKey, Option<Counted>>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

fn after_stamp(p: &Path) -> (Option<u64>, Option<SystemTime>) {
    match std::fs::metadata(p) {
        Ok(m) => (Some(m.len()), m.modified().ok()),
        Err(_) => (None, None),
    }
}

/// None = nothing to list (absent on both sides, or put back as it was).
fn count_sides(before: &Side, after: &Side) -> Option<Counted> {
    let status = match (before, after) {
        (Side::Absent, Side::Absent) => return None,
        (Side::Absent, _) => "A",
        (_, Side::Absent) => "D",
        _ => "M",
    };
    let too_large = matches!(before, Side::TooLarge) || matches!(after, Side::TooLarge);
    let binary = matches!(before, Side::Binary) || matches!(after, Side::Binary);
    let (added, removed) = match (before, after) {
        (Side::Text(a), Side::Text(b)) => {
            if a == b {
                return None;
            }
            line_counts(a, b)
        }
        (Side::Absent, Side::Text(b)) => line_counts("", b),
        (Side::Text(a), Side::Absent) => line_counts(a, ""),
        _ => (0, 0),
    };
    Some(Counted {
        status,
        added,
        removed,
        too_large,
        binary,
    })
}

fn source_of(b: &Before, git_has: bool) -> &'static str {
    match b {
        Before::Backup(_) => "backup",
        Before::Absent => "none",
        Before::Git if git_has => "git",
        Before::Git => "none",
        Before::Original(_) => "transcript",
    }
}

/// The pure-ish core of `session_changes` (filesystem reads, no transcript lookup).
pub fn changes_from(t: &Touches, cwd: &Path, history: Option<&Path>, scope: Scope) -> SessionChanges {
    let p = plan(t, cwd, history, scope);
    let git_rels: Vec<String> = p
        .files
        .iter()
        .filter(|f| f.before == Before::Git)
        .map(|f| f.rel.clone())
        .collect();
    let base = if git_rels.is_empty() {
        None
    } else {
        git_base(cwd, p.since.as_deref())
    };
    let git = git_sides(cwd, base.as_deref(), &git_rels);
    let mut files = Vec::new();
    for f in &p.files {
        let counted = match &f.before {
            Before::Backup(b) => {
                let (len, mt) = after_stamp(&f.abs);
                let key = (b.clone(), f.abs.clone(), len, mt);
                let hit = counted_cache().lock().ok().and_then(|c| c.get(&key).cloned());
                match hit {
                    Some(c) => c,
                    None => {
                        let c = count_sides(&read_side(b), &read_side(&f.abs));
                        if let Ok(mut cache) = counted_cache().lock() {
                            if cache.len() > 4096 {
                                cache.clear();
                            }
                            cache.insert(key, c.clone());
                        }
                        c
                    }
                }
            }
            Before::Absent => count_sides(&Side::Absent, &read_side(&f.abs)),
            Before::Original(text) => count_sides(&bytes_side(text.as_bytes().to_vec()), &read_side(&f.abs)),
            Before::Git => count_sides(git.get(&f.rel).unwrap_or(&Side::Absent), &read_side(&f.abs)),
        };
        let Some(c) = counted else { continue };
        files.push(ChangedFile {
            path: f.rel.clone(),
            status: c.status.into(),
            added: c.added,
            removed: c.removed,
            too_large: c.too_large,
            binary: c.binary,
            before_source: source_of(&f.before, git.contains_key(&f.rel)).into(),
            also_changed_by: vec![],
            root: f.root.as_ref().map(|r| r.to_string_lossy().replace('\\', "/")),
        });
    }
    SessionChanges {
        files,
        since: p.since,
        has_backups: p.has_backups,
        outside: p.outside,
        reason: None,
        cwd: Some(cwd.to_string_lossy().into_owned()),
        unseen: None,
    }
}

/// One file's diff. `rel` must be one of the files in scope (anything else is refused).
pub fn file_from(
    t: &Touches,
    cwd: &Path,
    history: Option<&Path>,
    scope: Scope,
    rel: &str,
) -> Result<ChangeFileDiff, String> {
    let p = plan(t, cwd, history, scope);
    let want = cmp_key(Path::new(&rel.replace('\\', "/")));
    let Some(f) = p.files.iter().find(|f| cmp_key(Path::new(&f.rel)) == want) else {
        return Err("not a file this session changed".into());
    };
    let (before, git_has) = match &f.before {
        Before::Backup(b) => (read_side(b), false),
        Before::Absent => (Side::Absent, false),
        Before::Original(text) => (bytes_side(text.as_bytes().to_vec()), false),
        Before::Git => match git_sides(
            cwd,
            git_base(cwd, p.since.as_deref()).as_deref(),
            std::slice::from_ref(&f.rel),
        )
        .remove(&f.rel)
        {
            Some(s) => (s, true),
            None => (Side::Absent, false),
        },
    };
    let after = read_side(&f.abs);
    let c = count_sides(&before, &after).unwrap_or(Counted {
        status: "M",
        added: 0,
        removed: 0,
        too_large: false,
        binary: false,
    });
    let text = |s: &Side| match s {
        Side::Text(t) => Some(t.clone()),
        Side::Absent => Some(String::new()),
        _ => None,
    };
    let (h, more) = match (text(&before), text(&after)) {
        (Some(a), Some(b)) if !c.too_large && !c.binary => hunks(&a, &b),
        _ => (vec![], 0),
    };
    Ok(ChangeFileDiff {
        path: f.rel.clone(),
        status: c.status.into(),
        hunks: h,
        added: c.added,
        removed: c.removed,
        more_rows: more,
        too_large: c.too_large,
        binary: c.binary,
        before_source: source_of(&f.before, git_has).into(),
    })
}

fn touched_set(t: &Touches, cwd: &Path) -> HashSet<String> {
    t.calls.iter().map(|c| cmp_key(&absolute(&c.path, cwd))).collect()
}

fn history_dir(uuid: &str) -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".claude").join("file-history").join(uuid))
}

/// The transcript and Claude Code's own working dir for a session the webview names.
fn open_session(working_dir: &str, uuid: &str) -> Result<(Touches, PathBuf), String> {
    crate::path::refuse_remote_path(working_dir)?;
    crate::path::reject_unsafe_component(uuid, "session uuid")?;
    let path = crate::resume::transcript_path(working_dir, uuid)?;
    let t = read_touches_cached(&path)?;
    let cwd = session_cwd(working_dir, &t)?;
    Ok((t, cwd))
}

/// The worktrees `git worktree list --porcelain` names, run in `dir` (none outside a repository).
fn listed_worktrees(dir: &Path) -> Vec<PathBuf> {
    // B702: bounded like every local git read
    let Some(o) = crate::git_cmds::git_out(dir, &["worktree", "list", "--porcelain"])
        .ok()
        .filter(|o| o.status.success())
    else {
        return vec![];
    };
    String::from_utf8_lossy(&o.stdout)
        .lines()
        .filter_map(|l| l.strip_prefix("worktree "))
        .map(|p| PathBuf::from(p.trim()))
        .collect()
}

/// `child` is `parent` or inside it: component by component, on the real paths where both exist
/// (a short 8.3 name, a junction), else on the lexical ones.
fn inside_or_same(child: &Path, parent: &Path) -> bool {
    if same_dir(child, parent) {
        return true;
    }
    let lexical = |p: &Path| crate::path::normalize_lexically(p);
    if rel_inside(&lexical(child), &lexical(parent)).is_some() {
        return true;
    }
    match (std::fs::canonicalize(child), std::fs::canonicalize(parent)) {
        (Ok(c), Ok(p)) => rel_inside(&c, &p).is_some(),
        _ => false,
    }
}

/// B479: a subagent's own folder is believed only when it belongs to the session's project: the
/// session's working dir itself, a folder under it (Claude Code's `.claude/worktrees/<name>`), or
/// another worktree `git worktree list` names from the working dir - never the checkout the working
/// dir itself sits in (a dotfiles repository at the home folder would make the home folder "the
/// project"). The sidecar and the transcript are files on disk; a crafted one must not point the
/// view (and git) at any other folder.
fn belongs_to(candidate: &Path, base: &Path) -> bool {
    if inside_or_same(candidate, base) {
        return true;
    }
    listed_worktrees(base)
        .iter()
        .any(|w| same_dir(w, candidate) && !inside_or_same(base, w))
}

/// B479: the working dir a subagent's changes are computed in: its worktree (the sidecar's
/// `worktreePath`), else its transcript's own `cwd`, each only when it belongs to the session's
/// project (`belongs_to`); else the session's own (`base`, checked against its transcript).
fn subagent_cwd(base: &Path, worktree: Option<&str>, t: &Touches) -> PathBuf {
    [worktree, t.cwd.as_deref()]
        .into_iter()
        .flatten()
        .map(str::trim)
        .filter(|c| !c.is_empty() && crate::path::refuse_remote_path(c).is_ok())
        .map(PathBuf::from)
        .find(|c| belongs_to(c, base))
        .unwrap_or_else(|| base.to_path_buf())
}

/// B479: one subagent's own transcript (`<session>/subagents/agent-<id>.jsonl` under the projects
/// root) and its working dir. After `/clear` (B483) the current conversation is looked in first,
/// then the pane's own id, where a subagent opened before the clear lives. `session_dir` opens the
/// parent session the subagent was found under and returns its working dir, checked against its
/// transcript as for the session's own changes.
fn open_subagent_in_root(
    projects_root: &Path,
    pane_uuid: &str,
    current_uuid: &str,
    agent_id: &str,
    session_dir: impl Fn(&str) -> Result<PathBuf, String>,
) -> Result<(Touches, PathBuf), String> {
    let mut ids = vec![current_uuid];
    if pane_uuid != current_uuid {
        ids.push(pane_uuid);
    }
    let mut last = String::from("no subagent");
    for id in ids {
        match crate::subagent::subagent_jsonl_in_root(projects_root, id, agent_id) {
            Ok((path, worktree)) => {
                let base = session_dir(id)?;
                let t = read_touches_cached_with(&path, true)?;
                let cwd = subagent_cwd(&base, worktree.as_deref(), &t);
                return Ok((t, cwd));
            }
            Err(e) => last = e,
        }
    }
    Err(last)
}

/// What the webview asked about: the session's transcript, or (B479) one subagent's, with the
/// backups folder to compare with. A subagent's files are compared with what its first call on each
/// found (`originalFile` in its own transcript), so the session's own uncommitted work is not put on
/// it; a file whose result does not say falls back to git (the commit from before its first call).
/// Never the session's backups: they name the files as the SESSION found them.
fn open_scope(
    working_dir: &str,
    pane_uuid: &str,
    agent_id: Option<&str>,
) -> Result<(Touches, PathBuf, Option<PathBuf>), String> {
    let uuid = crate::transcript_follow::current(pane_uuid);
    match agent_id {
        Some(id) => {
            let root = dirs::home_dir()
                .ok_or_else(|| "no home dir".to_string())?
                .join(".claude")
                .join("projects");
            let (t, cwd) = open_subagent_in_root(&root, pane_uuid, &uuid, id, |sid| {
                open_session(working_dir, sid).map(|(_, cwd)| cwd)
            })?;
            Ok((t, cwd, None))
        }
        None => {
            let (t, cwd) = open_session(working_dir, &uuid)?;
            let hist = history_dir(&uuid);
            Ok((t, cwd, hist))
        }
    }
}

fn blocking_changes(
    working_dir: &str,
    pane_uuid: &str,
    agent_id: Option<&str>,
    scope: Scope,
    others: &[OtherSession],
) -> Result<SessionChanges, String> {
    let (t, cwd, hist) = open_scope(working_dir, pane_uuid, agent_id)?;
    // a subagent's list is its whole run (it has no turns of his)
    let scope = if agent_id.is_some() { Scope::Session } else { scope };
    let uuid = crate::transcript_follow::current(pane_uuid);
    let uuid = uuid.as_str();
    let mut out = changes_from(&t, &cwd, hist.as_deref(), scope);
    let from = if scope == Scope::Session {
        t.started.clone().or(out.since.clone())
    } else {
        out.since.clone()
    };
    if let Some(from) = from.filter(|_| agent_id.is_none()) {
        let listed: Vec<String> = out
            .files
            .iter()
            .filter(|f| f.root.is_none())
            .map(|f| f.path.clone())
            .collect();
        out.unseen =
            crate::changes_unseen::unseen(&cwd, &from, git_base(&cwd, Some(&from)).as_deref(), &listed);
    }
    if !out.files.is_empty() {
        for o in others.iter().filter(|o| o.uuid != uuid) {
            let Ok((ot, ocwd)) = open_session(&o.working_dir, &o.uuid) else {
                continue;
            };
            let theirs = touched_set(&ot, &ocwd);
            for f in &mut out.files {
                if theirs.contains(&cmp_key(&absolute(&f.path, &cwd))) && !f.also_changed_by.contains(&o.name)
                {
                    f.also_changed_by.push(o.name.clone());
                }
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn session_changes(
    working_dir: String,
    uuid: String,
    scope: Scope,
    others: Option<Vec<OtherSession>>,
    agent_id: Option<String>,
) -> Result<SessionChanges, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // B483: what the conversation the pane shows now changed (after `/clear`, the new one):
        // `open_scope` maps the pane's uuid through `transcript_follow::current`.
        blocking_changes(
            &working_dir,
            &uuid,
            agent_id.as_deref(),
            scope,
            &others.unwrap_or_default(),
        )
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

#[tauri::command]
pub async fn session_change_file(
    working_dir: String,
    uuid: String,
    path: String,
    scope: Scope,
    agent_id: Option<String>,
) -> Result<ChangeFileDiff, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // B483 (the current conversation) and B479 (a subagent's own transcript), as in `session_changes`
        let (t, cwd, hist) = open_scope(&working_dir, &uuid, agent_id.as_deref())?;
        let scope = if agent_id.is_some() { Scope::Session } else { scope };
        file_from(&t, &cwd, hist.as_deref(), scope, &path)
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

#[cfg(test)]
mod tests;
