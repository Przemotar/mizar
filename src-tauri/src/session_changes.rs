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

// ------------------------------------------------------------------------------------------------
// The transcript, filtered to what this module reads.

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Touch {
    /// As the call or the snapshot spelled it (absolute, or relative to the working dir).
    pub path: String,
    pub line: usize,
    pub ts: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Snapshot {
    pub line: usize,
    pub ts: Option<String>,
    /// `isSnapshotUpdate: true` - a correction of an earlier snapshot, not a new message.
    pub update: bool,
    /// key -> backup file name (None = the file did not exist then, or a name that is not one).
    pub tracked: BTreeMap<String, Option<String>>,
}

/// B479: comparable key -> (the path as spelled, what the first call found: Some(None) = it did not
/// exist, None = the result did not say).
/// B488: the text is shared (`Arc<str>`): the tail cache keeps one copy, a read clones a pointer.
pub type Originals = BTreeMap<String, (String, Option<Option<std::sync::Arc<str>>>)>;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Touches {
    pub calls: Vec<Touch>,
    pub snapshots: Vec<Snapshot>,
    /// The line and time of his last typed message (used when there is no snapshot).
    pub last_human: Option<(usize, Option<String>)>,
    /// The session's working dir as Claude Code spells it (the first record's `cwd`).
    pub cwd: Option<String>,
    /// B608: the first record's time (when the session began).
    pub started: Option<String>,
    /// Lines filtered so far (the next appended line's index).
    pub lines: usize,
    /// B479: collected for a subagent's transcript only (None = not collected): per file, as its
    /// first successful file call's result spelled it, the file as the subagent FOUND it - Claude
    /// Code's `toolUseResult.originalFile` (Some(None) = it did not exist; None = the result did not
    /// say, compare with git).
    /// Keyed by the file's comparable key (as the transcript's own cwd resolves it), so two
    /// spellings of one file keep the FIRST call's original; the value carries the spelled path.
    pub originals: Option<Originals>,
}

/// `<16 hex>@v<digits>` - nothing else names a backup (no separators, no `..`, no absolute path).
pub fn valid_backup_name(name: &str) -> bool {
    let Some((stem, ver)) = name.split_once("@v") else {
        return false;
    };
    stem.len() == 16
        && stem
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && !ver.is_empty()
        && ver.len() <= 9
        && ver.bytes().all(|b| b.is_ascii_digit())
}

fn is_human_record(rec: &Value) -> bool {
    if rec.get("type").and_then(|t| t.as_str()) != Some("user") {
        return false;
    }
    if rec.get("isMeta").and_then(|m| m.as_bool()) == Some(true)
        || rec.get("isSidechain").and_then(|m| m.as_bool()) == Some(true)
    {
        return false;
    }
    match rec.pointer("/message/content") {
        Some(Value::String(_)) => true,
        Some(Value::Array(parts)) => {
            parts
                .iter()
                .any(|p| p.get("type").and_then(|t| t.as_str()) == Some("text"))
                && !parts
                    .iter()
                    .any(|p| p.get("type").and_then(|t| t.as_str()) == Some("tool_result"))
        }
        _ => false,
    }
}

/// Filter appended lines into `out` (their indexes continue from `out.lines`).
pub fn filter_into<'a>(out: &mut Touches, lines: impl Iterator<Item = &'a str>) {
    for line in lines {
        let i = out.lines;
        out.lines += 1;
        if crate::transcript_records::is_api_request_line(line) {
            continue;
        }
        let want_cwd = out.cwd.is_none() && line.contains("\"cwd\"");
        let want_start = out.started.is_none() && line.contains("\"timestamp\"");
        let snap = line.contains("\"file-history-snapshot\"");
        let call =
            line.contains("\"tool_use\"") && FILE_TOOLS.iter().any(|t| line.contains(&format!("\"{t}\"")));
        let human = !snap && !call && line.contains("\"user\"") && !line.contains("\"tool_result\"");
        let original =
            out.originals.is_some() && line.contains("\"toolUseResult\"") && line.contains("\"filePath\"");
        if !snap && !call && !human && !want_cwd && !want_start && !original {
            continue;
        }
        let Ok(rec) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if want_cwd {
            if let Some(c) = rec.get("cwd").and_then(|c| c.as_str()) {
                if !c.trim().is_empty() {
                    out.cwd = Some(c.to_string());
                }
            }
        }
        let ts = rec.get("timestamp").and_then(|t| t.as_str()).map(str::to_string);
        if out.started.is_none() {
            out.started.clone_from(&ts);
        }
        if snap && rec.get("type").and_then(|t| t.as_str()) == Some("file-history-snapshot") {
            let mut tracked = BTreeMap::new();
            if let Some(map) = rec
                .pointer("/snapshot/trackedFileBackups")
                .and_then(|m| m.as_object())
            {
                for (k, v) in map {
                    let name = v
                        .get("backupFileName")
                        .and_then(|b| b.as_str())
                        .filter(|b| valid_backup_name(b))
                        .map(str::to_string);
                    tracked.insert(k.clone(), name);
                }
            }
            let ts = rec
                .pointer("/snapshot/timestamp")
                .and_then(|t| t.as_str())
                .map(str::to_string)
                .or(ts);
            let update = rec.get("isSnapshotUpdate").and_then(|u| u.as_bool()) == Some(true);
            out.snapshots.push(Snapshot {
                line: i,
                ts,
                update,
                tracked,
            });
            continue;
        }
        if original {
            if let Some(map) = out.originals.as_mut() {
                record_original(map, &rec, out.cwd.as_deref());
            }
        }
        if is_human_record(&rec) {
            out.last_human = Some((i, ts.clone()));
            continue;
        }
        if rec.get("type").and_then(|t| t.as_str()) != Some("assistant") {
            continue;
        }
        let Some(content) = rec.pointer("/message/content").and_then(|c| c.as_array()) else {
            continue;
        };
        for block in content {
            if block.get("type").and_then(|t| t.as_str()) != Some("tool_use") {
                continue;
            }
            let name = block.get("name").and_then(|n| n.as_str()).unwrap_or("");
            if !FILE_TOOLS.contains(&name) {
                continue;
            }
            let p = block
                .get("input")
                .and_then(|i| i.get("file_path").or_else(|| i.get("notebook_path")))
                .and_then(|p| p.as_str())
                .map(str::trim)
                .unwrap_or("");
            if !p.is_empty() {
                out.calls.push(Touch {
                    path: p.to_string(),
                    line: i,
                    ts: ts.clone(),
                });
            }
        }
    }
}

/// B479: a file call's result: the file as the call found it, first result per file only - the
/// file named by its comparable key (`cwd`: the transcript's own, for a relative spelling).
fn record_original(map: &mut Originals, rec: &Value, cwd: Option<&str>) {
    let Some(r) = rec.get("toolUseResult") else {
        return;
    };
    let Some(path) = r.get("filePath").and_then(|p| p.as_str()).map(str::trim) else {
        return;
    };
    if path.is_empty() {
        return;
    }
    let key = cmp_key(&absolute(path, Path::new(cwd.unwrap_or(""))));
    if map.contains_key(&key) {
        return;
    }
    let found = match (r.get("type").and_then(|t| t.as_str()), r.get("originalFile")) {
        (Some("create"), _) | (_, Some(Value::Null)) => Some(None),
        (_, Some(Value::String(text))) if text.len() as u64 <= MAX_FILE_BYTES => {
            Some(Some(std::sync::Arc::from(text.as_str())))
        }
        _ => None,
    };
    map.insert(key, (path.to_string(), found));
}

/// Filter a whole transcript (the tests read fixtures with it).
#[cfg(test)]
pub fn filter_transcript<'a>(lines: impl Iterator<Item = &'a str>) -> Touches {
    let mut out = Touches::default();
    filter_into(&mut out, lines);
    out
}

/// Per transcript: the bytes consumed (up to the last full line) and the filter so far.
struct Tail {
    offset: u64,
    mtime: Option<SystemTime>,
    touches: Touches,
}
fn tails() -> &'static Mutex<HashMap<PathBuf, Tail>> {
    static C: OnceLock<Mutex<HashMap<PathBuf, Tail>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Read one transcript's touches, only what was appended since the last read. Lossy: a
/// half-written line waits for its newline; bad UTF-8 is replaced, not an error.
pub fn read_touches_cached(path: &Path) -> Result<Touches, String> {
    read_touches_cached_with(path, false)
}

/// B479: `originals` = also collect what each file call found (a subagent's transcript).
fn read_touches_cached_with(path: &Path, originals: bool) -> Result<Touches, String> {
    let fresh = || Touches {
        originals: originals.then(BTreeMap::new),
        ..Touches::default()
    };
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(fresh()),
        Err(e) => return Err(format!("could not read the transcript: {e}")),
    };
    let len = meta.len();
    let mtime = meta.modified().ok();
    let mut map = tails().lock().map_err(|e| e.to_string())?;
    let mut tail = map.remove(path).unwrap_or_else(|| Tail {
        offset: 0,
        mtime: None,
        touches: fresh(),
    });
    // shorter than what was read (rewritten / truncated), or read before without the originals:
    // start over
    if len < tail.offset || (originals && tail.touches.originals.is_none()) {
        tail = Tail {
            offset: 0,
            mtime: None,
            touches: fresh(),
        };
    }
    if len > tail.offset || tail.mtime != mtime {
        let mut f = std::fs::File::open(path).map_err(|e| format!("could not read the transcript: {e}"))?;
        f.seek(SeekFrom::Start(tail.offset))
            .map_err(|e| format!("could not read the transcript: {e}"))?;
        let mut buf = Vec::with_capacity((len - tail.offset) as usize);
        f.take(len - tail.offset)
            .read_to_end(&mut buf)
            .map_err(|e| format!("could not read the transcript: {e}"))?;
        if let Some(end) = buf.iter().rposition(|b| *b == b'\n') {
            let text = String::from_utf8_lossy(&buf[..=end]);
            filter_into(&mut tail.touches, text.lines());
            tail.offset += end as u64 + 1;
        }
        tail.mtime = mtime;
    }
    let got = tail.touches.clone();
    if map.len() > 64 {
        map.clear();
    }
    map.insert(path.to_path_buf(), tail);
    Ok(got)
}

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
    let mut cmd = crate::git_command();
    cmd.args(["rev-list", "-1", &before, "HEAD"]).current_dir(cwd);
    match cmd.output() {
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

// ------------------------------------------------------------------------------------------------
// The line diff: one function counts (the list) and draws (the file).

fn split_lines(s: &str) -> Vec<&str> {
    if s.is_empty() {
        return vec![];
    }
    let t = s.strip_suffix('\n').unwrap_or(s);
    t.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Op {
    Eq,
    Del,
    Ins,
}

/// Myers' O(ND) diff of two line lists (common head and tail trimmed first). A middle that needs
/// more than `MAX_D` edits is all removed, then all added.
pub fn diff_ops(a: &[&str], b: &[&str]) -> Vec<Op> {
    let mut head = 0;
    while head < a.len() && head < b.len() && a[head] == b[head] {
        head += 1;
    }
    let mut tail = 0;
    while tail < a.len() - head && tail < b.len() - head && a[a.len() - 1 - tail] == b[b.len() - 1 - tail] {
        tail += 1;
    }
    let am = &a[head..a.len() - tail];
    let bm = &b[head..b.len() - tail];
    let mut ops = vec![Op::Eq; head];
    ops.extend(myers_middle(am, bm));
    ops.extend(std::iter::repeat(Op::Eq).take(tail));
    ops
}

fn myers_middle(a: &[&str], b: &[&str]) -> Vec<Op> {
    let (n, m) = (a.len() as i64, b.len() as i64);
    let all = || {
        let mut v = vec![Op::Del; a.len()];
        v.extend(std::iter::repeat(Op::Ins).take(b.len()));
        v
    };
    if n == 0 || m == 0 {
        return all();
    }
    let max = (n + m).min(MAX_D as i64);
    let off = max + 1;
    let mut v = vec![0i64; (2 * max + 3) as usize];
    // trace[d] = V before step d, for k in [-d-1, d+1]
    let mut trace: Vec<Vec<i64>> = Vec::new();
    let mut found: Option<i64> = None;
    'outer: for d in 0..=max {
        trace.push(v[(off - d - 1) as usize..=(off + d + 1) as usize].to_vec());
        let mut k = -d;
        while k <= d {
            let idx = (k + off) as usize;
            let mut x = if k == -d || (k != d && v[idx - 1] < v[idx + 1]) {
                v[idx + 1]
            } else {
                v[idx - 1] + 1
            };
            let mut y = x - k;
            while x < n && y < m && a[x as usize] == b[y as usize] {
                x += 1;
                y += 1;
            }
            v[idx] = x;
            if x >= n && y >= m {
                found = Some(d);
                break 'outer;
            }
            k += 2;
        }
    }
    let Some(dmax) = found else {
        return all();
    };
    let mut ops = Vec::new();
    let (mut x, mut y) = (n, m);
    for d in (0..=dmax).rev() {
        let vp = &trace[d as usize];
        let get = |k: i64| vp[(k + d + 1) as usize];
        let k = x - y;
        let prev_k = if k == -d || (k != d && get(k - 1) < get(k + 1)) {
            k + 1
        } else {
            k - 1
        };
        let prev_x = get(prev_k);
        let prev_y = prev_x - prev_k;
        while x > prev_x && y > prev_y {
            ops.push(Op::Eq);
            x -= 1;
            y -= 1;
        }
        if d > 0 {
            if x == prev_x {
                ops.push(Op::Ins);
            } else {
                ops.push(Op::Del);
            }
        }
        x = prev_x;
        y = prev_y;
    }
    ops.reverse();
    ops
}

/// (added, removed) lines between two texts - the counts of `diff_ops`.
pub fn line_counts(before: &str, after: &str) -> (u32, u32) {
    let ops = diff_ops(&split_lines(before), &split_lines(after));
    let added = ops.iter().filter(|o| **o == Op::Ins).count() as u32;
    let removed = ops.iter().filter(|o| **o == Op::Del).count() as u32;
    (added, removed)
}

/// Hunks with `CONTEXT` lines around the changes, numbered, capped at `MAX_ROWS` rows.
pub fn hunks(before: &str, after: &str) -> (Vec<Vec<DiffRow>>, u32) {
    let a = split_lines(before);
    let b = split_lines(after);
    let ops = diff_ops(&a, &b);
    // number every row once
    let mut rows: Vec<(Op, Option<u32>, Option<u32>, &str)> = Vec::with_capacity(ops.len());
    let (mut i, mut j) = (0usize, 0usize);
    for op in &ops {
        match op {
            Op::Eq => {
                rows.push((Op::Eq, Some(i as u32 + 1), Some(j as u32 + 1), a[i]));
                i += 1;
                j += 1;
            }
            Op::Del => {
                rows.push((Op::Del, Some(i as u32 + 1), None, a[i]));
                i += 1;
            }
            Op::Ins => {
                rows.push((Op::Ins, None, Some(j as u32 + 1), b[j]));
                j += 1;
            }
        }
    }
    // windows around the changes, merged when they touch
    let mut windows: Vec<(usize, usize)> = Vec::new();
    for (idx, r) in rows.iter().enumerate() {
        if r.0 == Op::Eq {
            continue;
        }
        let s = idx.saturating_sub(CONTEXT);
        let e = (idx + CONTEXT + 1).min(rows.len());
        match windows.last_mut() {
            Some(w) if s <= w.1 => w.1 = w.1.max(e),
            _ => windows.push((s, e)),
        }
    }
    let mut out = Vec::new();
    let mut sent = 0usize;
    let mut more = 0usize;
    for (s, e) in windows {
        if sent >= MAX_ROWS {
            more += e - s;
            continue;
        }
        let take = (e - s).min(MAX_ROWS - sent);
        more += (e - s) - take;
        sent += take;
        out.push(
            rows[s..s + take]
                .iter()
                .map(|(op, o, n, text)| DiffRow {
                    t: match op {
                        Op::Eq => "ctx",
                        Op::Del => "del",
                        Op::Ins => "add",
                    },
                    old: *o,
                    new: *n,
                    text: (*text).to_string(),
                })
                .collect(),
        );
    }
    (out, more as u32)
}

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
    let mut cmd = crate::git_command();
    cmd.args(["worktree", "list", "--porcelain"]).current_dir(dir);
    let Some(o) = cmd.output().ok().filter(|o| o.status.success()) else {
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
mod tests {
    use super::*;
    use std::fs;

    /// A fixture: a working dir `<tmp>/mock/alpha` and a history folder `<tmp>/fh/<sid>`.
    struct Fx {
        _tmp: tempdir_lite::TempDir,
        cwd: PathBuf,
        hist: PathBuf,
    }

    mod tempdir_lite {
        pub struct TempDir(pub std::path::PathBuf);
        impl Drop for TempDir {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
    }

    fn fx(name: &str) -> Fx {
        let root = std::env::temp_dir().join(format!("b430-{name}-{}", uuid::Uuid::new_v4()));
        let cwd = root.join("mock").join("alpha");
        let hist = root.join("fh").join("sid-1");
        fs::create_dir_all(&cwd).unwrap();
        fs::create_dir_all(&hist).unwrap();
        Fx {
            _tmp: tempdir_lite::TempDir(root),
            cwd,
            hist,
        }
    }

    fn abs(cwd: &Path, rel: &str) -> String {
        absolute(rel, cwd).to_string_lossy().into_owned()
    }

    fn call(tool: &str, path: &str, ts: &str) -> String {
        let key = if tool == "NotebookEdit" {
            "notebook_path"
        } else {
            "file_path"
        };
        serde_json::json!({"type":"assistant","timestamp":ts,"message":{"content":[{"type":"tool_use","id":"t","name":tool,"input":{key: path}}]}}).to_string()
    }
    fn human(text: &str, ts: &str) -> String {
        serde_json::json!({"type":"user","timestamp":ts,"uuid":"u","message":{"content":text}}).to_string()
    }
    fn result() -> String {
        serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"ok"}]}}).to_string()
    }
    fn snap(entries: &[(&str, Option<&str>)], ts: &str) -> String {
        let mut m = serde_json::Map::new();
        for (k, v) in entries {
            m.insert((*k).into(), serde_json::json!({"backupFileName": v, "version": 2, "backupTime": ts, "realParentDir": "/mock/alpha"}));
        }
        serde_json::json!({"type":"file-history-snapshot","messageId":"u","snapshot":{"messageId":"u","trackedFileBackups":m,"timestamp":ts},"isSnapshotUpdate":false}).to_string()
    }

    fn touches(lines: &[String]) -> Touches {
        let text = lines.join("\n");
        filter_transcript(text.lines())
    }

    #[test]
    fn counts_lines_like_a_diff() {
        assert_eq!(line_counts("a\nb\nc\n", "a\nB\nc\n"), (1, 1));
        assert_eq!(line_counts("", "x\ny\n"), (2, 0));
        assert_eq!(line_counts("x\ny", ""), (0, 2));
        assert_eq!(line_counts("a\nb\nc\nd\n", "a\nc\nd\ne\n"), (1, 1));
        assert_eq!(line_counts("a\r\nb\r\n", "a\nb\n"), (0, 0));
        assert_eq!(line_counts("1\n2\n3\n", "0\n1\n2\n3\n"), (1, 0));
    }

    #[test]
    fn the_stem_is_sha256_of_the_absolute_path() {
        // sha256("/mock/alpha/hello.txt")[..16], computed independently
        use sha2::{Digest, Sha256};
        let p = Path::new("/mock/alpha/hello.txt");
        let want: String = Sha256::digest(b"/mock/alpha/hello.txt")
            .iter()
            .take(8)
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(backup_stem(p), want);
        assert_eq!(backup_stem(p).len(), 16);
    }

    /// B498 (report 2026-11-08-2245, owner pick A): files the session changed in a folder next to its
    /// own (a sibling worktree) are listed under that folder once Claude Code tracked them; a mere
    /// call (declined, failed) and Claude Code's scratchpad stay out, counted.
    #[test]
    fn b498_tracked_files_outside_the_working_dir_are_listed_under_their_folder() {
        let f = fx("b498");
        let side = f.cwd.parent().unwrap().join("alpha-wt");
        fs::create_dir_all(side.join(".git")).unwrap();
        fs::create_dir_all(side.join("v1")).unwrap();
        fs::write(side.join("v1").join("core.ts"), "one\nTWO\n").unwrap();
        fs::write(side.join("v1").join("tried.ts"), "secret\n").unwrap();
        let core = abs(&side, "v1/core.ts");
        let tried = abs(&side, "v1/tried.ts");
        let stem = backup_stem(Path::new(&core));
        fs::write(f.hist.join(format!("{stem}@v1")), "one\ntwo\n").unwrap();
        let scratch = std::env::temp_dir()
            .join("claude")
            .join("b498-probe")
            .join("s.py");
        let scratch = scratch.to_string_lossy().into_owned();
        let t = touches(&[
            human("go", "2026-11-09T10:00:00Z"),
            call("Edit", &core, "2026-11-09T10:00:01Z"),
            call("Edit", &tried, "2026-11-09T10:00:02Z"),
            call("Write", &scratch, "2026-11-09T10:00:03Z"),
            snap(
                &[(core.as_str(), Some(&format!("{stem}@v2")))],
                "2026-11-09T10:01:00Z",
            ),
        ]);
        let c = changes_from(&t, &f.cwd, Some(&f.hist), Scope::Session);
        assert_eq!(c.files.len(), 1, "{:?}", c.files);
        let got = &c.files[0];
        assert_eq!(got.path, core.replace('\\', "/"));
        assert_eq!(
            got.root.as_deref(),
            Some(side.to_string_lossy().replace('\\', "/").as_str())
        );
        assert_eq!((got.added, got.removed), (1, 1));
        assert_eq!(c.outside, 2);
        let d = file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, &got.path).unwrap();
        assert_eq!((d.added, d.removed), (1, 1));
        assert!(file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, &tried).is_err());

        // security review: a snapshot key with no backup outside any repository (a forged record
        // naming a key file) is never read; a file the session created inside the worktree is
        let keys = f.cwd.parent().unwrap().join("dot-ssh");
        fs::create_dir_all(&keys).unwrap();
        fs::write(keys.join("id_x"), "PRIVATE\n").unwrap();
        let key = abs(&keys, "id_x");
        fs::write(side.join("v1").join("new.ts"), "fresh\n").unwrap();
        let created = abs(&side, "v1/new.ts");
        let t2 = touches(&[
            human("go", "2026-11-09T10:00:00Z"),
            call("Write", &created, "2026-11-09T10:00:01Z"),
            snap(
                &[(key.as_str(), None), (created.as_str(), None)],
                "2026-11-09T10:01:00Z",
            ),
        ]);
        let c2 = changes_from(&t2, &f.cwd, Some(&f.hist), Scope::Session);
        let paths: Vec<&str> = c2.files.iter().map(|x| x.path.as_str()).collect();
        assert_eq!(paths, vec![created.replace('\\', "/").as_str()]);
        assert_eq!(c2.files[0].status, "A");
        assert!(file_from(&t2, &f.cwd, Some(&f.hist), Scope::Session, &key).is_err());
    }

    #[test]
    fn paths_outside_the_working_dir_are_refused() {
        let cwd = Path::new("/mock/alpha");
        assert_eq!(
            rel_inside(Path::new("/mock/alpha/src/a.ts"), cwd).as_deref(),
            Some("src/a.ts")
        );
        assert_eq!(rel_inside(Path::new("/mock/alphabet/a.ts"), cwd), None);
        assert_eq!(rel_inside(Path::new("/mock/beta/a.ts"), cwd), None);
        assert_eq!(rel_inside(Path::new("/mock/alpha"), cwd), None);
    }

    #[test]
    fn the_filter_keeps_calls_snapshots_and_his_last_message() {
        let t = touches(&[
            human("go", "2026-11-02T10:00:00Z"),
            snap(&[], "2026-11-02T10:00:00Z"),
            call("Write", "/mock/alpha/a.txt", "2026-11-02T10:00:01Z"),
            result(),
            call("Read", "/mock/alpha/b.txt", "2026-11-02T10:00:02Z"),
            call("NotebookEdit", "/mock/alpha/n.ipynb", "2026-11-02T10:00:03Z"),
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/mock/alpha/half"#.to_string(),
        ]);
        assert_eq!(
            t.calls.iter().map(|c| c.path.as_str()).collect::<Vec<_>>(),
            vec!["/mock/alpha/a.txt", "/mock/alpha/n.ipynb"]
        );
        assert_eq!(t.snapshots.len(), 1);
        assert_eq!(t.last_human.as_ref().map(|h| h.0), Some(0));
    }

    /// The measured layout: a created file (no v1), an edited one (v1 = before), one first touched
    /// in the second turn, one deleted, one outside the working dir.
    fn measured(f: &Fx) -> Touches {
        let cwd = &f.cwd;
        fs::write(cwd.join("hello.txt"), "hello world\n").unwrap();
        fs::write(cwd.join("seed.txt"), "seed2\n").unwrap();
        fs::write(cwd.join("keep.txt"), "a1\nb2\nc3\n").unwrap();
        fs::write(cwd.join("new2.txt"), "x\n").unwrap();
        // gone.txt was deleted by the session (no file now)
        let st = |rel: &str| backup_stem(&absolute(rel, cwd));
        fs::write(f.hist.join(format!("{}@v1", st("seed.txt"))), "seed\n").unwrap();
        fs::write(f.hist.join(format!("{}@v1", st("keep.txt"))), "a1\na2\na3\n").unwrap();
        fs::write(f.hist.join(format!("{}@v1", st("gone.txt"))), "old\nlines\n").unwrap();
        fs::write(f.hist.join(format!("{}@v2", st("hello.txt"))), "hello world\n").unwrap();
        fs::write(f.hist.join(format!("{}@v2", st("seed.txt"))), "seed2\n").unwrap();
        fs::write(f.hist.join(format!("{}@v2", st("keep.txt"))), "a1\nb2\na3\n").unwrap();
        let hello2 = format!("{}@v2", st("hello.txt"));
        let seed2 = format!("{}@v2", st("seed.txt"));
        let keep2 = format!("{}@v2", st("keep.txt"));
        touches(&[
            human("turn one", "2026-11-02T10:00:00Z"),
            snap(&[], "2026-11-02T10:00:00Z"),
            call("Write", &abs(cwd, "hello.txt"), "2026-11-02T10:00:01Z"),
            call("Edit", &abs(cwd, "hello.txt"), "2026-11-02T10:00:02Z"),
            call("Edit", &abs(cwd, "seed.txt"), "2026-11-02T10:00:03Z"),
            call("Edit", &abs(cwd, "keep.txt"), "2026-11-02T10:00:04Z"),
            call("Write", "/mock/elsewhere/x.txt", "2026-11-02T10:00:05Z"),
            human("turn two", "2026-11-02T10:05:00Z"),
            snap(
                &[
                    ("hello.txt", Some(&hello2)),
                    ("seed.txt", Some(&seed2)),
                    ("keep.txt", Some(&keep2)),
                ],
                "2026-11-02T10:05:00Z",
            ),
            call("Edit", &abs(cwd, "keep.txt"), "2026-11-02T10:05:01Z"),
            call("Write", &abs(cwd, "new2.txt"), "2026-11-02T10:05:02Z"),
            call("Edit", &abs(cwd, "gone.txt"), "2026-11-02T10:05:03Z"),
        ])
    }

    fn by_path(c: &SessionChanges) -> BTreeMap<String, (String, u32, u32, String)> {
        c.files
            .iter()
            .map(|f| {
                (
                    f.path.clone(),
                    (f.status.clone(), f.added, f.removed, f.before_source.clone()),
                )
            })
            .collect()
    }

    #[test]
    fn session_scope_compares_with_the_first_backup() {
        let f = fx("session");
        let t = measured(&f);
        let c = changes_from(&t, &f.cwd, Some(&f.hist), Scope::Session);
        let m = by_path(&c);
        assert_eq!(m["hello.txt"], ("A".into(), 1, 0, "none".into()));
        assert_eq!(m["seed.txt"], ("M".into(), 1, 1, "backup".into()));
        assert_eq!(m["keep.txt"], ("M".into(), 2, 2, "backup".into()));
        assert_eq!(m["new2.txt"], ("A".into(), 1, 0, "none".into()));
        assert_eq!(m["gone.txt"], ("D".into(), 0, 2, "backup".into()));
        assert_eq!(c.outside, 1);
        assert!(c.has_backups);
        assert_eq!(c.since.as_deref(), Some("2026-11-02T10:00:01Z"));
        // the order is the order of first touch
        assert_eq!(c.files[0].path, "hello.txt");
    }

    #[test]
    fn turn_scope_compares_with_the_last_snapshot() {
        let f = fx("turn");
        let t = measured(&f);
        let c = changes_from(&t, &f.cwd, Some(&f.hist), Scope::Turn);
        let m = by_path(&c);
        assert_eq!(m.len(), 3, "{m:?}");
        assert_eq!(m["keep.txt"], ("M".into(), 1, 1, "backup".into()));
        assert_eq!(m["new2.txt"], ("A".into(), 1, 0, "none".into()));
        assert_eq!(m["gone.txt"], ("D".into(), 0, 2, "backup".into()));
        assert_eq!(c.since.as_deref(), Some("2026-11-02T10:05:00Z"));
    }

    #[test]
    fn one_file_returns_its_hunks_and_refuses_others() {
        let f = fx("file");
        let t = measured(&f);
        let k = file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "keep.txt").unwrap();
        let kinds: Vec<(&str, Option<u32>, Option<u32>, &str)> = k.hunks[0]
            .iter()
            .map(|r| (r.t, r.old, r.new, r.text.as_str()))
            .collect();
        assert_eq!(
            kinds,
            vec![
                ("ctx", Some(1), Some(1), "a1"),
                ("del", Some(2), None, "a2"),
                ("del", Some(3), None, "a3"),
                ("add", None, Some(2), "b2"),
                ("add", None, Some(3), "c3"),
            ]
        );
        assert_eq!((k.added, k.removed, k.status.as_str()), (2, 2, "M"));
        let h = file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "hello.txt").unwrap();
        assert_eq!((h.status.as_str(), h.added, h.removed), ("A", 1, 0));
        let g = file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "gone.txt").unwrap();
        assert_eq!((g.status.as_str(), g.added, g.removed), ("D", 0, 2));
        assert!(file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "../../etc/passwd").is_err());
        assert!(file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "unrelated.txt").is_err());
        assert!(file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "/mock/elsewhere/x.txt").is_err());
    }

    #[test]
    fn the_list_and_the_diff_count_the_same() {
        let cases = [
            ("a\nb\nc\nd\ne\n", "a\nx\nc\ny\ne\nz\n"),
            ("1\n2\n3\n4\n5\n6\n7\n8\n", "8\n1\n2\n3\n5\n6\n7\n"),
            ("", "only\nnew\n"),
            ("gone\n", ""),
        ];
        for (a, b) in cases {
            let (added, removed) = line_counts(a, b);
            let (h, more) = hunks(a, b);
            let rows: Vec<&DiffRow> = h.iter().flatten().collect();
            assert_eq!(more, 0);
            assert_eq!(
                rows.iter().filter(|r| r.t == "add").count() as u32,
                added,
                "{a:?} -> {b:?}"
            );
            assert_eq!(
                rows.iter().filter(|r| r.t == "del").count() as u32,
                removed,
                "{a:?} -> {b:?}"
            );
        }
    }

    #[test]
    fn a_big_created_file_is_drawn_up_to_the_cap() {
        let body: String = (0..5000).map(|i| format!("line {i}\n")).collect();
        let (h, more) = hunks("", &body);
        let drawn: usize = h.iter().map(|x| x.len()).sum();
        assert_eq!(drawn, MAX_ROWS);
        assert_eq!(more as usize, 5000 - MAX_ROWS);
        assert_eq!(line_counts("", &body), (5000, 0));
        // a far-apart change in a long file: two hunks with context, not the whole file
        let long: String = (0..3000).map(|i| format!("l{i}\n")).collect();
        let changed = long
            .replace("\nl10\n", "\nL10\n")
            .replace("\nl2900\n", "\nL2900\n");
        let (h, _) = hunks(&long, &changed);
        assert_eq!(h.len(), 2);
        assert_eq!(h[0].len(), 2 * CONTEXT + 2);
        assert_eq!(h[1][0].old, Some(2901 - CONTEXT as u32));
    }

    #[test]
    fn a_crafted_backup_name_is_not_followed() {
        for bad in [
            "../../etc/passwd",
            "C:\\Windows\\win.ini",
            "/etc/passwd",
            "0123456789abcdef@v1/../x",
            "0123456789ABCDEF@v1",
            "0123456789abcde@v1",
            "0123456789abcdef@v",
        ] {
            assert!(!valid_backup_name(bad), "{bad}");
        }
        assert!(valid_backup_name("0123456789abcdef@v12"));
        let t = touches(&[snap(
            &[
                ("a.txt", Some("../../../secret")),
                ("b.txt", Some("0123456789abcdef@v2")),
            ],
            "t0",
        )]);
        assert_eq!(t.snapshots[0].tracked["a.txt"], None);
        assert_eq!(
            t.snapshots[0].tracked["b.txt"].as_deref(),
            Some("0123456789abcdef@v2")
        );
    }

    #[test]
    fn inside_is_decided_component_by_component() {
        // U+0130 lowercases to two characters: a byte slice of the lowercased string would cut wrong
        let cwd = Path::new("/mock/\u{130}stanbul/\u{17c}\u{f3}\u{142}w");
        let a = Path::new("/mock/\u{130}stanbul/\u{17c}\u{f3}\u{142}w/src/Caf\u{e9}.ts");
        assert_eq!(rel_inside(a, cwd).as_deref(), Some("src/Caf\u{e9}.ts"));
        assert_eq!(
            rel_inside(Path::new("/mock/\u{130}stanbul/\u{17c}\u{f3}\u{142}wx/a.ts"), cwd),
            None
        );
        if FOLD_CASE {
            let upper = Path::new("/MOCK/\u{130}STANBUL/\u{17b}\u{d3}\u{141}W/a.ts");
            assert_eq!(rel_inside(upper, cwd).as_deref(), Some("a.ts"));
        }
    }

    #[test]
    fn the_working_dir_must_be_the_transcripts_own() {
        let f = fx("cwd");
        let own = f.cwd.to_string_lossy().into_owned();
        let t =
            touches(&[serde_json::json!({"type":"user","cwd": own,"message":{"content":"hi"}}).to_string()]);
        assert_eq!(t.cwd.as_deref(), Some(own.as_str()));
        // the same folder, spelled otherwise: Claude Code's spelling is what the module computes with
        let respelled = if FOLD_CASE {
            own.to_uppercase()
        } else {
            format!("{own}/.")
        };
        assert_eq!(session_cwd(&respelled, &t).unwrap(), PathBuf::from(&own));
        // another folder, or a network path, is refused
        let other = f.cwd.parent().unwrap().join("beta");
        fs::create_dir_all(&other).unwrap();
        assert!(session_cwd(&other.to_string_lossy(), &t).is_err());
        assert!(session_cwd("//server/share/alpha", &t).is_err());
        assert!(open_session("//server/share/alpha", "sid").is_err());
    }

    #[test]
    fn a_snapshot_update_is_not_a_turn_boundary() {
        let f = fx("update");
        let cwd = f.cwd.clone();
        fs::write(cwd.join("a.txt"), "two\n").unwrap();
        fs::write(
            f.hist
                .join(format!("{}@v1", backup_stem(&absolute("a.txt", &cwd)))),
            "one\n",
        )
        .unwrap();
        let upd = snap(&[], "t2").replace("\"isSnapshotUpdate\":false", "\"isSnapshotUpdate\":true");
        let t = touches(&[
            human("go", "t0"),
            snap(&[], "t0"),
            call("Edit", &abs(&cwd, "a.txt"), "t1"),
            upd,
        ]);
        assert!(t.snapshots[1].update);
        let c = changes_from(&t, &cwd, Some(&f.hist), Scope::Turn);
        assert_eq!(
            c.files.len(),
            1,
            "the edit before an update record is still this turn's"
        );
        assert_eq!(c.since.as_deref(), Some("t0"));
    }

    #[test]
    fn a_transcript_is_read_only_where_it_grew() {
        use std::io::Write as _;
        let f = fx("tail");
        let path = f.hist.parent().unwrap().join("t.jsonl");
        let first = format!(
            "{}\n{}\n",
            human("go", "t0"),
            call("Write", "/mock/alpha/a.txt", "t1")
        );
        fs::write(&path, &first).unwrap();
        assert_eq!(read_touches_cached(&path).unwrap().calls.len(), 1);
        // a half-written line waits for its newline
        let second = call("Write", "/mock/alpha/b.txt", "t2");
        let (head, rest) = second.split_at(20);
        let append = |s: &str| {
            fs::OpenOptions::new()
                .append(true)
                .open(&path)
                .unwrap()
                .write_all(s.as_bytes())
                .unwrap()
        };
        append(head);
        assert_eq!(read_touches_cached(&path).unwrap().calls.len(), 1);
        append(&format!("{rest}\n"));
        let t = read_touches_cached(&path).unwrap();
        assert_eq!(
            t.calls.iter().map(|c| c.path.as_str()).collect::<Vec<_>>(),
            vec!["/mock/alpha/a.txt", "/mock/alpha/b.txt"]
        );
        assert!(t.calls[1].line > t.calls[0].line);
        // rewritten shorter: read again from the start
        fs::write(&path, format!("{}\n", call("Edit", "/mock/alpha/c.txt", "t3"))).unwrap();
        assert_eq!(
            read_touches_cached(&path).unwrap().calls[0].path,
            "/mock/alpha/c.txt"
        );
    }

    #[test]
    fn large_and_binary_files_are_flagged_not_read() {
        let f = fx("large");
        let cwd = f.cwd.clone();
        fs::write(cwd.join("big.bin"), vec![b'a'; (MAX_FILE_BYTES + 1) as usize]).unwrap();
        fs::write(cwd.join("img.png"), [0x89u8, 0, 1, 2]).unwrap();
        let t = touches(&[
            human("go", "2026-11-02T10:00:00Z"),
            call("Write", &abs(&cwd, "big.bin"), "2026-11-02T10:00:01Z"),
            call("Write", &abs(&cwd, "img.png"), "2026-11-02T10:00:02Z"),
        ]);
        let c = changes_from(&t, &cwd, Some(&f.hist), Scope::Session);
        let big = c.files.iter().find(|x| x.path == "big.bin").unwrap();
        assert!(big.too_large && big.added == 0);
        let img = c.files.iter().find(|x| x.path == "img.png").unwrap();
        assert!(img.binary);
        let ft = file_from(&t, &cwd, Some(&f.hist), Scope::Session, "big.bin").unwrap();
        assert!(ft.too_large && ft.hunks.is_empty());
    }

    #[test]
    fn a_file_put_back_as_it_was_is_not_listed() {
        let f = fx("same");
        let cwd = f.cwd.clone();
        fs::write(cwd.join("same.txt"), "x\n").unwrap();
        fs::write(
            f.hist
                .join(format!("{}@v1", backup_stem(&absolute("same.txt", &cwd)))),
            "x\n",
        )
        .unwrap();
        let t = touches(&[human("go", "t0"), call("Edit", &abs(&cwd, "same.txt"), "t1")]);
        assert!(changes_from(&t, &cwd, Some(&f.hist), Scope::Session)
            .files
            .is_empty());
    }

    #[test]
    fn a_relative_call_path_and_a_snapshot_key_name_one_file() {
        let f = fx("rel");
        let cwd = f.cwd.clone();
        fs::create_dir_all(cwd.join("src")).unwrap();
        fs::write(cwd.join("src").join("a.ts"), "b\n").unwrap();
        let stem = backup_stem(&absolute("src/a.ts", &cwd));
        fs::write(f.hist.join(format!("{stem}@v1")), "a\n").unwrap();
        fs::write(f.hist.join(format!("{stem}@v2")), "b\n").unwrap();
        let v2 = format!("{stem}@v2");
        let key = if cfg!(windows) { "src\\a.ts" } else { "src/a.ts" };
        let t = touches(&[
            human("go", "t0"),
            call("Edit", &abs(&cwd, "src/a.ts"), "t1"),
            human("again", "t2"),
            snap(&[(key, Some(&v2))], "t2"),
        ]);
        let c = changes_from(&t, &cwd, Some(&f.hist), Scope::Session);
        assert_eq!(c.files.len(), 1);
        assert_eq!(c.files[0].path, "src/a.ts");
        assert_eq!((c.files[0].added, c.files[0].removed), (1, 1));
        // nothing since the last message
        assert!(changes_from(&t, &cwd, Some(&f.hist), Scope::Turn)
            .files
            .is_empty());
    }

    #[test]
    fn without_backups_a_file_git_does_not_know_reads_as_created() {
        let f = fx("nobackup");
        let cwd = f.cwd.clone();
        fs::write(cwd.join("n.txt"), "one\ntwo\n").unwrap();
        let t = touches(&[human("go", "t0"), call("Write", &abs(&cwd, "n.txt"), "t1")]);
        let missing = f.hist.join("does-not-exist");
        let c = changes_from(&t, &cwd, Some(&missing), Scope::Session);
        assert!(!c.has_backups);
        assert_eq!(by_path(&c)["n.txt"], ("A".into(), 2, 0, "none".into()));
    }

    /// A git repo in `cwd` whose commits carry the dates the test gives them.
    fn git(cwd: &Path, date: &str, args: &[&str]) {
        let ok = crate::git_command()
            .args(["-c", "user.name=mock", "-c", "user.email=mock@example.com"])
            .args(args)
            .current_dir(cwd)
            .env("GIT_AUTHOR_DATE", date)
            .env("GIT_COMMITTER_DATE", date)
            .status()
            .unwrap()
            .success();
        assert!(ok, "git {args:?}");
    }
    fn commit_all(cwd: &Path, date: &str) {
        git(cwd, date, &["add", "-A"]);
        git(cwd, date, &["commit", "-q", "-m", "work"]);
    }

    /// B472 (his shot 2026-11-07): a session that only created files has no history folder, and the
    /// files it committed read as no change: HEAD already held them.
    #[test]
    fn without_backups_work_committed_after_the_start_still_counts() {
        let f = fx("nobackup-committed");
        let cwd = f.cwd.clone();
        git(&cwd, "2026-11-01T08:00:00Z", &["init", "-q"]);
        fs::write(cwd.join("old.txt"), "one\ntwo\n").unwrap();
        commit_all(&cwd, "2026-11-01T08:00:00Z");
        fs::write(cwd.join("new.txt"), "a\nb\nc\n").unwrap();
        fs::write(cwd.join("old.txt"), "one\nTWO\nthree\n").unwrap();
        commit_all(&cwd, "2026-11-02T10:30:00Z");
        let t = touches(&[
            snap(&[], "2026-11-02T10:00:00.830Z"),
            human("go", "2026-11-02T10:00:00.900Z"),
            call("Write", &abs(&cwd, "new.txt"), "2026-11-02T10:10:00.000Z"),
            call("Edit", &abs(&cwd, "old.txt"), "2026-11-02T10:11:00.000Z"),
        ]);
        let missing = f.hist.join("does-not-exist");
        for scope in [Scope::Session, Scope::Turn] {
            let c = changes_from(&t, &cwd, Some(&missing), scope);
            let got = by_path(&c);
            assert_eq!(got["new.txt"], ("A".into(), 3, 0, "none".into()), "{scope:?}");
            assert_eq!(got["old.txt"], ("M".into(), 2, 1, "git".into()), "{scope:?}");
        }
        let d = file_from(&t, &cwd, Some(&missing), Scope::Turn, "old.txt").unwrap();
        assert_eq!(d.status, "M");
    }

    #[test]
    fn without_backups_uncommitted_work_is_compared_as_before() {
        let f = fx("nobackup-dirty");
        let cwd = f.cwd.clone();
        git(&cwd, "2026-11-01T08:00:00Z", &["init", "-q"]);
        fs::write(cwd.join("old.txt"), "one\n").unwrap();
        commit_all(&cwd, "2026-11-01T08:00:00Z");
        fs::write(cwd.join("old.txt"), "one\ntwo\n").unwrap();
        let t = touches(&[
            human("go", "2026-11-02T10:00:00Z"),
            call("Edit", &abs(&cwd, "old.txt"), "2026-11-02T10:10:00Z"),
        ]);
        let c = changes_from(&t, &cwd, Some(&f.hist.join("does-not-exist")), Scope::Session);
        assert_eq!(by_path(&c)["old.txt"], ("M".into(), 1, 0, "git".into()));
    }

    #[test]
    fn a_repo_with_no_commit_before_the_work_reads_it_as_created() {
        let f = fx("nobackup-first-commit");
        let cwd = f.cwd.clone();
        git(&cwd, "2026-11-02T10:30:00Z", &["init", "-q"]);
        fs::write(cwd.join("new.txt"), "a\n").unwrap();
        commit_all(&cwd, "2026-11-02T10:30:00Z");
        let t = touches(&[
            human("go", "2026-11-02T10:00:00Z"),
            call("Write", &abs(&cwd, "new.txt"), "2026-11-02T10:10:00Z"),
        ]);
        let c = changes_from(&t, &cwd, Some(&f.hist.join("does-not-exist")), Scope::Session);
        assert_eq!(by_path(&c)["new.txt"], ("A".into(), 1, 0, "none".into()));
    }

    #[test]
    fn a_stamp_that_is_not_a_date_falls_back_to_head() {
        assert_eq!(
            before_arg("2026-11-02T10:00:00.830Z").as_deref(),
            Some("--before=2026-11-02T10:00:00Z")
        );
        assert_eq!(before_arg("t0"), None);
        assert_eq!(before_arg("--all"), None);
    }

    /// B479: a subagent's own transcript under `<projects>/<slug>/<session>/subagents/`, with its
    /// sidecar (`worktreePath` when it runs in a worktree).
    fn subagent_fixture(root: &Path, session: &str, agent: &str, lines: &[String], worktree: Option<&Path>) {
        let dir = root.join("-mock-alpha").join(session).join("subagents");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("agent-{agent}.jsonl")), lines.join("\n") + "\n").unwrap();
        let mut meta =
            serde_json::json!({"toolUseId": format!("toolu_{agent}"), "agentType": "general-purpose"});
        if let Some(w) = worktree {
            meta["worktreePath"] = serde_json::Value::String(w.to_string_lossy().into_owned());
        }
        fs::write(dir.join(format!("agent-{agent}.meta.json")), meta.to_string()).unwrap();
    }
    /// A file call's result as Claude Code writes it: `originalFile` = the file as the call found it.
    fn found(path: &str, original: Option<&str>) -> String {
        serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"ok"}]},
            "toolUseResult":{"filePath": path, "oldString": "a", "newString": "b", "originalFile": original}})
        .to_string()
    }
    fn created(path: &str) -> String {
        serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"ok"}]},
            "toolUseResult":{"type": "create", "filePath": path, "content": "x", "originalFile": null}})
        .to_string()
    }
    fn cwd_line(cwd: &Path) -> String {
        serde_json::json!({"type":"user","cwd": cwd.to_string_lossy(),"message":{"content":"the brief"}})
            .to_string()
    }
    fn projects(f: &Fx) -> PathBuf {
        f.cwd.parent().unwrap().parent().unwrap().join("projects")
    }

    /// B479 (owner 2026-11-07): inside a subagent, the changes are ITS calls only, in its worktree
    /// (a worktree of the project's repository); a file its result says nothing about is compared
    /// with the commit from before its first call.
    #[test]
    fn b479_a_subagent_in_a_worktree_of_the_project_lists_its_own_files() {
        let f = fx("b479-sub");
        let root = projects(&f);
        git(&f.cwd, "2026-11-01T08:00:00Z", &["init", "-q"]);
        fs::write(f.cwd.join("old.txt"), "one\ntwo\n").unwrap();
        commit_all(&f.cwd, "2026-11-01T08:00:00Z");
        let wt = f.cwd.parent().unwrap().join("alpha-wt");
        let wt_arg = wt.to_string_lossy().into_owned();
        git(
            &f.cwd,
            "2026-11-01T08:00:00Z",
            &["worktree", "add", "-q", "-b", "w", &wt_arg],
        );
        fs::write(wt.join("old.txt"), "one\nTWO\nthree\n").unwrap();
        fs::write(wt.join("new.txt"), "a\nb\n").unwrap();
        let sub = [
            human("the brief", "2026-11-02T10:00:00Z"),
            call("Edit", &abs(&wt, "old.txt"), "2026-11-02T10:00:01Z"),
            result(),
            call("Write", &abs(&wt, "new.txt"), "2026-11-02T10:00:02Z"),
            created(&abs(&wt, "new.txt")),
        ];
        subagent_fixture(&root, "sid-1", "a1", &sub, Some(&wt));
        let base = f.cwd.clone();
        let (t, cwd) = open_subagent_in_root(&root, "sid-1", "sid-1", "a1", |_| Ok(base.clone())).unwrap();
        assert!(same_dir(&cwd, &wt));
        let c = changes_from(&t, &cwd, None, Scope::Session);
        let got = by_path(&c);
        assert_eq!(got.len(), 2, "{got:?}");
        assert_eq!(got["old.txt"], ("M".into(), 2, 1, "git".into()));
        assert_eq!(got["new.txt"], ("A".into(), 2, 0, "none".into()));
        let d = file_from(&t, &cwd, None, Scope::Session, "old.txt").unwrap();
        assert_eq!((d.added, d.removed), (2, 1));
        assert!(file_from(&t, &cwd, None, Scope::Session, "mine.txt").is_err());
    }

    /// B479 review: without a worktree the subagent shares the session's folder; the session's own
    /// uncommitted work (+50 lines in a.ts, a b.ts it created) is not the subagent's. "Before" is what
    /// the subagent's first call found; a later result for the same file does not replace it.
    #[test]
    fn b479_the_sessions_uncommitted_work_is_not_put_on_the_subagent() {
        let f = fx("b479-shared");
        let root = projects(&f);
        git(&f.cwd, "2026-11-01T08:00:00Z", &["init", "-q"]);
        fs::write(f.cwd.join("a.ts"), "base\n").unwrap();
        commit_all(&f.cwd, "2026-11-01T08:00:00Z");
        let session_a: String = std::iter::once("base\n".to_string())
            .chain((1..=50).map(|i| format!("session line {i}\n")))
            .collect();
        fs::write(f.cwd.join("a.ts"), format!("{session_a}sub one\nsub two\n")).unwrap();
        fs::write(f.cwd.join("b.ts"), "x\ny\n").unwrap();
        fs::write(f.cwd.join("c.ts"), "new\n").unwrap();
        let (a, b, c) = (abs(&f.cwd, "a.ts"), abs(&f.cwd, "b.ts"), abs(&f.cwd, "c.ts"));
        let sub = [
            cwd_line(&f.cwd),
            call("Edit", &a, "2026-11-02T10:00:01Z"),
            found(&a, Some(&session_a)),
            call("Edit", &b, "2026-11-02T10:00:02Z"),
            found(&b, Some("x\n")),
            call("Write", &c, "2026-11-02T10:00:03Z"),
            created(&c),
            call("Edit", &a, "2026-11-02T10:00:04Z"),
            found(&a, Some("a later read of the file\n")),
        ];
        subagent_fixture(&root, "sid-1", "a2", &sub, None);
        let base = f.cwd.clone();
        let (t, cwd) = open_subagent_in_root(&root, "sid-1", "sid-1", "a2", |_| Ok(base.clone())).unwrap();
        assert!(same_dir(&cwd, &f.cwd));
        let got = by_path(&changes_from(&t, &cwd, None, Scope::Session));
        assert_eq!(got["a.ts"], ("M".into(), 2, 0, "transcript".into()));
        assert_eq!(got["b.ts"], ("M".into(), 1, 0, "transcript".into()));
        assert_eq!(got["c.ts"], ("A".into(), 1, 0, "none".into()));
        let d = file_from(&t, &cwd, None, Scope::Session, "a.ts").unwrap();
        assert_eq!((d.added, d.removed), (2, 0));
        // the session's own reading never collects what calls found
        let session_t = touches(&[call("Edit", &a, "t1"), found(&a, Some("x"))]);
        assert!(session_t.originals.is_none());
    }

    /// B479 review (security): a sidecar or transcript naming a folder outside the project is not
    /// believed - the view stays in the session's folder and lists nothing from there. A folder
    /// under the project (Claude Code's `.claude/worktrees/<name>`) is; one opened before `/clear`
    /// (B483) is found under the pane's own id; a crafted id is refused.
    #[test]
    fn b479_a_subagent_folder_outside_the_project_is_not_used() {
        let f = fx("b479-outside");
        let root = projects(&f);
        let elsewhere = f.cwd.parent().unwrap().parent().unwrap().join("elsewhere");
        fs::create_dir_all(&elsewhere).unwrap();
        fs::write(elsewhere.join("secret.txt"), "do not show\n").unwrap();
        let secret = abs(&elsewhere, "secret.txt");
        subagent_fixture(
            &root,
            "sid-1",
            "a3",
            &[
                cwd_line(&elsewhere),
                call("Write", &secret, "t1"),
                found(&secret, Some("")),
            ],
            Some(&elsewhere),
        );
        let base = f.cwd.clone();
        let session = |_: &str| Ok(base.clone());
        let (t, cwd) = open_subagent_in_root(&root, "sid-1", "sid-new", "a3", session).unwrap();
        assert!(same_dir(&cwd, &f.cwd), "{cwd:?}");
        let c = changes_from(&t, &cwd, None, Scope::Session);
        assert!(c.files.is_empty());
        assert_eq!(c.outside, 1);
        assert!(file_from(&t, &cwd, None, Scope::Session, &secret).is_err());

        let inner = f.cwd.join(".claude").join("worktrees").join("w1");
        fs::create_dir_all(&inner).unwrap();
        fs::write(inner.join("n.txt"), "x\n").unwrap();
        let n = abs(&inner, "n.txt");
        subagent_fixture(
            &root,
            "sid-1",
            "a4",
            &[call("Write", &n, "t1"), created(&n)],
            Some(&inner),
        );
        let (t4, cwd4) = open_subagent_in_root(&root, "sid-1", "sid-1", "a4", session).unwrap();
        assert!(same_dir(&cwd4, &inner));
        assert_eq!(
            by_path(&changes_from(&t4, &cwd4, None, Scope::Session))["n.txt"].0,
            "A"
        );

        assert!(open_subagent_in_root(&root, "sid-1", "sid-1", "../a3", session).is_err());
        assert!(open_subagent_in_root(&root, "sid-1", "sid-1", "missing", session).is_err());
    }

    /// B479 second review: "the same project" is the working dir, a folder under it, or another
    /// worktree `git worktree list` names - not any folder of the same repository (a dotfiles repo
    /// at the home folder), and never the checkout the working dir itself sits in.
    #[test]
    fn b479_a_folder_of_the_same_repository_that_is_not_a_listed_worktree_is_refused() {
        let f = fx("b479-listed");
        git(&f.cwd, "2026-11-01T08:00:00Z", &["init", "-q"]);
        fs::write(f.cwd.join("README.md"), "x\n").unwrap();
        commit_all(&f.cwd, "2026-11-01T08:00:00Z");
        let base = f.cwd.join("pkg");
        let other = f.cwd.join("other");
        fs::create_dir_all(&base).unwrap();
        fs::create_dir_all(&other).unwrap();
        let wt = f.cwd.parent().unwrap().join("alpha-wt2");
        let wt_arg = wt.to_string_lossy().into_owned();
        git(
            &f.cwd,
            "2026-11-01T08:00:00Z",
            &["worktree", "add", "-q", "-b", "w2", &wt_arg],
        );
        // the checkout the working dir sits in, and a sibling folder of the same repository: refused
        assert!(!belongs_to(&f.cwd, &base));
        assert!(!belongs_to(&other, &base));
        // a real worktree of the repository and a folder under the working dir: accepted
        assert!(belongs_to(&wt, &base));
        assert!(belongs_to(&base.join("sub"), &base));
        // and through the cwd choice: a refused sidecar folder falls back to the working dir
        let t = Touches::default();
        let other_s = other.to_string_lossy().into_owned();
        assert!(same_dir(&subagent_cwd(&base, Some(&other_s), &t), &base));
        assert!(same_dir(&subagent_cwd(&base, Some(&wt_arg), &t), &wt));
    }

    /// B479 second review: two spellings of one file - the FIRST call's original wins, whatever order
    /// the spellings sort in.
    #[test]
    fn b479_two_spellings_of_one_file_keep_the_first_original() {
        let f = fx("b479-spell");
        fs::write(f.cwd.join("a.ts"), "first\nmore\n").unwrap();
        let plain = abs(&f.cwd, "a.ts");
        let dotted = abs(&f.cwd, "sub").replace('\\', "/") + "/../a.ts";
        let mut spellings = vec![dotted.clone(), plain.clone()];
        if cfg!(windows) {
            // a drive letter in the other case, the other separator
            let mut c = plain.replace('/', "\\");
            c.replace_range(0..1, &c[0..1].to_lowercase());
            spellings.push(c);
        }
        for (first, later) in [
            (spellings[0].clone(), spellings[1].clone()),
            (spellings[1].clone(), spellings[0].clone()),
        ]
        .into_iter()
        .chain(spellings.get(2).map(|c| (c.clone(), plain.clone())))
        {
            let mut t = Touches {
                originals: Some(BTreeMap::new()),
                ..Touches::default()
            };
            filter_into(
                &mut t,
                [
                    cwd_line(&f.cwd),
                    call("Edit", &first, "t1"),
                    found(&first, Some("first\n")),
                    call("Edit", &later, "t2"),
                    found(&later, Some("a later read\n")),
                ]
                .iter()
                .map(String::as_str),
            );
            assert_eq!(t.originals.as_ref().unwrap().len(), 1, "{first} / {later}");
            let got = by_path(&changes_from(&t, &f.cwd, None, Scope::Session));
            assert_eq!(
                got["a.ts"],
                ("M".into(), 1, 0, "transcript".into()),
                "{first} / {later}"
            );
        }
    }
}
