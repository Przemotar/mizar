use super::*;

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
pub(super) fn read_touches_cached_with(path: &Path, originals: bool) -> Result<Touches, String> {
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
