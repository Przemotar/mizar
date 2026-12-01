//! The resumable sessions of a project: found in its project folder (and worktrees), with title, first message, model, last activity and stats.
//! B83: split out of `resume.rs`; every item is re-exported from `crate::resume`.

use super::*;

/// T328: an entry returned by `list_resumable_sessions`.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ResumeSession {
    /// Session UUID (filename stem of jsonl).
    pub uuid: String,
    /// Last conversation activity, Unix epoch seconds - sort newest first. T569 #9: from the LAST
    /// `timestamp` in the jsonl CONTENT, not file mtime (external touches reset mtime).
    pub mtime: u64,
    /// First user message text (truncated ~120 chars) for picker preview.
    pub preview: String,
    /// s790 - the title Claude Code generated for this session (`{"type":"ai-title","aiTitle":"…"}`),
    /// so the list is not labelled by raw first messages. MEASURED on 150 transcripts: 78% carry one,
    /// and the value repeats identically, so the first hit is the current one. B345: a `/rename`
    /// (`custom-title`) wins over it, as in `read_resume_state`. `None` = no title on disk; the
    /// frontend falls back to `preview`.
    pub ai_title: Option<String>,
    /// s387: absolute cwd the session ran in, set ONLY for per-session git worktrees (their jsonl
    /// lives in a separate project dir). None = the agent's own dir. The frontend passes it as
    /// `working_dir_override` on resume: `claude --resume` resolves the session by CURRENT cwd.
    pub cwd: Option<String>,
    /// B276: what the next request after `--resume` reads again - the LAST main-thread assistant
    /// record's `input + cache_creation + cache_read` (output excluded). `None` = no usage record in
    /// the bounded tail (unknown, never 0).
    pub context_tokens: Option<u64>,
    /// B276: the model of that same record, so the row can say what share of its window it is.
    pub model: Option<String>,
}

/// B276: the context figure of a transcript and the model that measured it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ContextUsage {
    pub tokens: u64,
    pub model: Option<String>,
}

/// B276: the tail windows [`read_last_context_usage`] tries, smallest first. MEASURED over 2443
/// transcripts: the last usage record starts within 5 KB of the end at the median, 78 KB at p90,
/// 208 KB at p99, 852 KB at worst. 64 KB first (the size the activity-time read already takes,
/// so the list's scan cost stays near what it was), then wider; the 4 MB cap keeps a
/// hundreds-of-MB transcript from ever being read whole - past it the row shows no figure.
pub(crate) const CONTEXT_TAIL_WINDOWS: [u64; 4] = [64 * 1024, 256 * 1024, 1024 * 1024, 4 * 1024 * 1024];

/// B276: the last main-thread usage record of the transcript at `path`, from a bounded tail read.
pub(crate) fn read_last_context_usage(path: &std::path::Path) -> Option<ContextUsage> {
    read_last_context_usage_within(path, &CONTEXT_TAIL_WINDOWS)
}

/// The IO core of [`read_last_context_usage`] with the windows as a parameter (tests use small ones).
pub(crate) fn read_last_context_usage_within(
    path: &std::path::Path,
    windows: &[u64],
) -> Option<ContextUsage> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    for &window in windows {
        let start = len.saturating_sub(window);
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut buf = Vec::new();
        // `take`: a transcript growing while it is read never stretches the window.
        (&mut file).take(window).read_to_end(&mut buf).ok()?;
        let text = String::from_utf8_lossy(&buf);
        if let Some(found) = parse_last_context_usage(whole_rows(&text, start)) {
            return Some(found);
        }
        if start == 0 {
            return None;
        }
    }
    None
}

/// Pure core of [`read_last_context_usage`]: the LAST line that is a main-thread assistant record
/// with non-zero usage (Claude Code's `<synthetic>` rows carry zeros and are skipped).
pub(crate) fn parse_last_context_usage(content: &str) -> Option<ContextUsage> {
    content.lines().rev().find_map(|line| {
        // Cheap gates first; a 2.1.300 request record is never the conversation's own.
        if !line.contains("\"usage\"")
            || !line.contains("\"assistant\"")
            || crate::transcript_records::is_api_request_line(line)
        {
            return None;
        }
        let v = serde_json::from_str::<serde_json::Value>(line).ok()?;
        let tokens = super::state::main_thread_ctx_tokens(&v)?;
        let model = v
            .get("message")
            .and_then(|m| m.get("model"))
            .and_then(|m| m.as_str())
            .filter(|m| !m.is_empty() && !m.starts_with('<'))
            .map(str::to_string);
        Some(ContextUsage { tokens, model })
    })
}

/// T569 #9 / B345: the tail one Recent row reads ONCE, for its activity time and its `/rename`.
pub(crate) const ROW_TAIL: u64 = 64 * 1024;

/// The last `window` bytes of the transcript at `path` (lossy UTF-8) and the offset they start at.
pub(crate) fn read_tail_text(path: &std::path::Path, window: u64) -> Option<(String, u64)> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(window);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    // `take`: a transcript growing while it is read never stretches the window.
    (&mut file).take(window).read_to_end(&mut buf).ok()?;
    Some((String::from_utf8_lossy(&buf).into_owned(), start))
}

/// A window that starts mid-file starts mid-record: its whole rows only (I0035, the one place).
pub(crate) fn whole_rows(text: &str, start: u64) -> &str {
    if start == 0 {
        return text;
    }
    text.split_once('\n').map(|(_, rest)| rest).unwrap_or("")
}

/// T569 #9: last conversation activity (Unix secs) from the newest `"timestamp"` in the file tail,
/// as RFC-3339; falls back to the file mtime.
pub(crate) fn read_last_activity_secs(path: &std::path::Path, fallback_mtime: u64) -> u64 {
    read_tail_text(path, ROW_TAIL)
        .and_then(|(text, _)| parse_last_timestamp_secs(&text))
        .unwrap_or(fallback_mtime)
}

/// s811: the model a RESUMED session will run on - the last real `"model":"…"` in the transcript
/// tail, skipping CC's `"<synthetic>"` marker. On resume the spawn omits `--model` (CC restores the
/// session's own), so the init banner must not claim the agent default.
pub(crate) fn last_model_from_jsonl(path: &std::path::Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    const TAIL: u64 = 64 * 1024;
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    file.seek(SeekFrom::Start(len.saturating_sub(TAIL))).ok()?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    let content = String::from_utf8_lossy(&buf);
    parse_last_model(&content)
}

/// Pure core of [`last_model_from_jsonl`] — unit-testable without IO.
pub(crate) fn parse_last_model(content: &str) -> Option<String> {
    const MARKER: &str = "\"model\":\"";
    // B208: a 2.1.300 request record names the model of ANY query (a side query too); only the
    // conversation's own records count.
    for line in content.lines().rev() {
        if crate::transcript_records::is_api_request_line(line) {
            continue;
        }
        let mut search_end = line.len();
        while let Some(idx) = line[..search_end].rfind(MARKER) {
            let rest = &line[idx + MARKER.len()..];
            if let Some(end) = rest.find('"') {
                let value = &rest[..end];
                if !value.is_empty() && !value.starts_with('<') {
                    return Some(value.to_string());
                }
            }
            search_end = idx;
        }
    }
    None
}

/// The LAST `"timestamp":"<RFC3339>"` value in a jsonl chunk -> Unix secs. Pure.
pub(crate) fn parse_last_timestamp_secs(content: &str) -> Option<u64> {
    const MARKER: &str = "\"timestamp\":\"";
    let idx = content.rfind(MARKER)?;
    let rest = &content[idx + MARKER.len()..];
    let end = rest.find('"')?;
    let iso = &rest[..end];
    chrono::DateTime::parse_from_rfc3339(iso)
        .ok()
        .map(|dt| dt.timestamp().max(0) as u64)
}

/// s387: the FIRST `"cwd":"<path>"` value in a jsonl chunk, JSON backslashes unescaped. Pure.
/// Claude Code stamps every line with the session's cwd; the first suffices.
pub(crate) fn parse_first_cwd(content: &str) -> Option<String> {
    const MARKER: &str = "\"cwd\":\"";
    let idx = content.find(MARKER)?;
    let rest = &content[idx + MARKER.len()..];
    // Find the closing quote SKIPPING escaped `\"` (a POSIX cwd may contain `"`). An unterminated
    // value at the 8KB head-chunk boundary -> None.
    let bytes = rest.as_bytes();
    let mut i = 0usize;
    let end = loop {
        match bytes.get(i) {
            Some(b'"') => break i,
            Some(b'\\') => i += 2, // skip the escaped char (JSON escapes are ASCII)
            Some(_) => i += 1,
            None => return None,
        }
    };
    let raw = &rest[..end];
    if raw.is_empty() {
        return None;
    }
    Some(
        raw.replace("\\\\", "\\")
            .replace("\\/", "/")
            .replace("\\\"", "\""),
    )
}

/// s387: read the session's real cwd from the HEAD of its jsonl (first line carries it).
pub(crate) fn read_first_cwd(path: &std::path::Path) -> Option<String> {
    read_cwd_within(path, 8 * 1024)
}

/// Perf A: [`read_first_cwd`] for the Recent sweeps, read again only when the file changed.
fn scan_first_cwd(path: &std::path::Path) -> Option<String> {
    static FIRST: super::scan_cache::Memo<Option<String>> = super::scan_cache::Memo::new();
    FIRST.get(path, read_first_cwd)
}

/// I0010: the same from the first `head` bytes - a reader that meets transcripts opening with big
/// records that carry no cwd (snapshots, a pasted first message) reads further.
pub(crate) fn read_cwd_within(path: &std::path::Path, head: u64) -> Option<String> {
    use std::io::Read;
    let mut buf = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(head)
        .read_to_end(&mut buf)
        .ok()?;
    parse_first_cwd(&String::from_utf8_lossy(&buf))
}

/// B6: the (sanitized-repo-root, sanitized-agent-rel) pair for [`worktree_project_dir_matches`]:
///
/// * relative (`projects/alpha`, registry agents) - the rel part IS the input, the root is what
///   `resolve_working_dir` added;
/// * absolute (user-added projects) - the repo root is discovered on disk by [`find_repo_root`].
///
/// `None` = no worktree aggregation possible; the caller lists the single project dir.
pub(crate) fn worktree_match_keys(working_dir: &str, abs_str: &str) -> Option<(String, String)> {
    let sanitized = sanitize_claude_project_dir(abs_str);
    if !std::path::Path::new(working_dir).is_absolute() {
        let sanitized_rel = sanitize_claude_project_dir(working_dir);
        let root = sanitized.strip_suffix(&format!("-{sanitized_rel}"))?;
        return Some((root.to_string(), sanitized_rel));
    }
    let abs = std::path::Path::new(abs_str);
    let root = find_repo_root(abs)?;
    let rel = abs.strip_prefix(&root).ok()?;
    let rel_str = rel.to_string_lossy();
    if rel_str.is_empty() {
        // The working dir IS the repo root: no per-agent suffix to match on, so bail out rather
        // than match every project dir.
        return None;
    }
    let sanitized_rel = sanitize_claude_project_dir(&rel_str);
    let sanitized_root = sanitize_claude_project_dir(&root.to_string_lossy());
    Some((sanitized_root, sanitized_rel))
}

/// Nearest ancestor (inclusive) containing `.git`. A worktree has `.git` as a FILE, a clone as a
/// directory - `exists()` covers both.
pub(crate) fn find_repo_root(start: &std::path::Path) -> Option<std::path::PathBuf> {
    let mut cur = Some(start);
    while let Some(dir) = cur {
        if dir.join(".git").exists() {
            return Some(dir.to_path_buf());
        }
        cur = dir.parent();
    }
    None
}

/// s387: does a `~/.claude/projects/<dir>` name belong to a WORKTREE checkout of this agent?
/// Worktree cwd `<repo-root>\.claude\worktrees\<name>\<agent-rel>` sanitizes to
/// `<sanitized-root>--claude-worktrees-<name>-<sanitized-rel>`. Pure.
pub(crate) fn worktree_project_dir_matches(
    dir_name: &str,
    sanitized_root: &str,
    sanitized_rel: &str,
) -> bool {
    let prefix = format!("{sanitized_root}--claude-worktrees-");
    let suffix = format!("-{sanitized_rel}");
    dir_name.starts_with(&prefix)
        && dir_name.len() > prefix.len() + suffix.len()
        && dir_name.ends_with(&suffix)
}

/// T569 #10: CC replaces EVERY non-`[A-Za-z0-9-]` char with `-` (including `_`, no collapsing)
/// when naming `~/.claude/projects/<dir>`. T328: list past sessions resumable for a working dir.
#[tauri::command]
pub async fn list_resumable_sessions(working_dir: String) -> Result<Vec<ResumeSession>, String> {
    // s387: the scan sweeps every worktree project dir (head+tail reads per jsonl): off the main thread.
    tauri::async_runtime::spawn_blocking(move || list_resumable_sessions_blocking(&working_dir))
        .await
        .map_err(|e| format!("spawn_blocking join: {e}"))?
}

pub(crate) fn list_resumable_sessions_blocking(working_dir: &str) -> Result<Vec<ResumeSession>, String> {
    // `agent.working_dir` is RELATIVE, while claude-code sanitizes the ABSOLUTE path.
    // B328: the real path: Claude Code files a symlinked working dir under its target, and the
    // transcripts' `cwd` fields (compared in `collect_moved_out_sessions`) carry the real path too.
    let home = dirs::home_dir().ok_or_else(|| "no home dir".to_string())?;
    let projects_root = home.join(".claude").join("projects");
    let abs_path = crate::path::claude_cwd_in(&projects_root, &resolve_working_dir(working_dir));
    let abs_str = abs_path.to_string_lossy().to_string();
    // See `sanitize_claude_project_dir` for CC's folder naming.
    let sanitized = sanitize_claude_project_dir(&abs_str);
    list_resumable_sessions_in(&projects_root, working_dir, &abs_str, &sanitized)
}

/// The IO seam of [`list_resumable_sessions_blocking`]: tests point it at a fixture projects root.
pub(crate) fn list_resumable_sessions_in(
    projects_root: &std::path::Path,
    working_dir: &str,
    abs_str: &str,
    sanitized: &str,
) -> Result<Vec<ResumeSession>, String> {
    let project_dir = projects_root.join(sanitized);
    log::info!(
        "list_resumable_sessions: input={working_dir:?} abs={abs_str:?} sanitized={sanitized:?} dir={project_dir:?}"
    );
    let mut sessions = Vec::new();
    if project_dir.exists() {
        collect_resume_sessions(&project_dir, false, &mut sessions);
    } else {
        log::info!("list_resumable_sessions: no projects dir at {:?}", project_dir);
    }

    // s387 / B6: worktree sessions land in SEPARATE project dirs
    // (`<root>--claude-worktrees-<wt>-<rel>`). Aggregate them by sanitized root+rel, for relative
    // and absolute working dirs alike, reading each session's real cwd and skipping pruned
    // worktrees (`claude --resume` resolves by CURRENT cwd, so a missing dir is unresumable).
    if let Some((sanitized_root, sanitized_rel)) = worktree_match_keys(working_dir, abs_str) {
        match std::fs::read_dir(projects_root) {
            Ok(entries) => {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if worktree_project_dir_matches(&name, &sanitized_root, &sanitized_rel) {
                        collect_resume_sessions(&entry.path(), true, &mut sessions);
                    }
                }
            }
            // An unreadable projects root must not read as "no sessions".
            Err(e) => log::warn!(
                "list_resumable_sessions: cannot read projects root {projects_root:?}: {e} \
                 — worktree sessions will be missing from the list"
            ),
        }
    } else {
        log::debug!(
            "list_resumable_sessions: no worktree keys derivable for {working_dir:?} \
             (not under a git checkout?) — listing the single project dir only"
        );
    }

    collect_moved_out_sessions(projects_root, abs_str, sanitized, &mut sessions);

    sessions.sort_by_key(|s| std::cmp::Reverse(s.mtime));
    Ok(sessions)
}

/// T1907: EnterWorktree MOVES a session's `<uuid>.jsonl` to the worktree's project dir, whose name
/// carries no trace of the origin project. A session whose FIRST cwd is this project still belongs
/// in its list; it resumes in the worktree and is dropped once that is gone.
///
/// B458: a project whose folder IS the repo root has no rel part, so `worktree_match_keys` declines
/// and nothing else reads its worktrees: a session STARTED in one (first cwd = the worktree) belongs
/// here too. Only a cwd at the worktree's own root counts; a subfolder is another project's.
pub(crate) fn collect_moved_out_sessions(
    projects_root: &std::path::Path,
    abs_str: &str,
    sanitized: &str,
    out: &mut Vec<ResumeSession>,
) {
    let Some(root) = find_repo_root(std::path::Path::new(abs_str)) else {
        return;
    };
    let own_root = root == std::path::Path::new(abs_str);
    let root_key = root.to_string_lossy().to_lowercase().replace('\\', "/");
    let prefix = format!(
        "{}--claude-worktrees-",
        sanitize_claude_project_dir(&root.to_string_lossy())
    );
    let Ok(dirs) = std::fs::read_dir(projects_root) else {
        return;
    };
    for dir in dirs.flatten() {
        let dir_name = dir.file_name().to_string_lossy().to_string();
        if !dir_name.starts_with(&prefix) {
            continue;
        }
        let Ok(files) = std::fs::read_dir(dir.path()) else {
            continue;
        };
        for file in files.flatten() {
            let path = file.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let uuid = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("?")
                .to_string();
            if out.iter().any(|s| s.uuid == uuid) {
                continue;
            }
            let moved_out =
                scan_first_cwd(&path).is_some_and(|first| sanitize_claude_project_dir(&first) == sanitized);
            if !moved_out && !own_root {
                continue;
            }
            let Some(cwd) =
                scan_cwd_filed_under(&path, &dir_name).filter(|c| std::path::Path::new(c).is_dir())
            else {
                log::debug!("resume scan: skip moved {path:?} — its worktree cwd is gone");
                continue;
            };
            // `/a/b` and `/a-b` sanitize alike: the path itself says whose worktree this is.
            let under_root = cwd
                .to_lowercase()
                .replace('\\', "/")
                .starts_with(&format!("{root_key}/"));
            if !moved_out && (!under_root || !std::path::Path::new(&cwd).join(".git").exists()) {
                continue;
            }
            out.push(resume_session_at(&path, Some(cwd)));
        }
    }
}

/// Perf A: [`cwd_filed_under`] for the Recent sweeps (it may read a whole transcript), read again
/// only when the file changed. A file sits under one folder, so the path keys the folder too.
fn scan_cwd_filed_under(path: &std::path::Path, dir_name: &str) -> Option<String> {
    static FILED: super::scan_cache::Memo<Option<String>> = super::scan_cache::Memo::new();
    FILED.get(path, |p| cwd_filed_under(p, dir_name))
}

/// The first `cwd` in a transcript that Claude Code would file under `dir_name`.
pub(super) fn cwd_filed_under(path: &std::path::Path, dir_name: &str) -> Option<String> {
    use std::io::{BufRead, BufReader};
    let file = std::fs::File::open(path).ok()?;
    BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .find_map(|line| {
            if !line.contains("\"cwd\"") {
                return None;
            }
            let v: serde_json::Value = serde_json::from_str(&line).ok()?;
            let cwd = v.get("cwd")?.as_str()?;
            (sanitize_claude_project_dir(cwd) == dir_name).then(|| cwd.to_string())
        })
}

/// Scan one `~/.claude/projects/<dir>` for `*.jsonl` sessions. `worktree_mode` also reads each
/// session's cwd and DROPS those whose cwd no longer exists (pruned worktree -> unresumable).
pub(crate) fn collect_resume_sessions(
    project_dir: &std::path::Path,
    worktree_mode: bool,
    out: &mut Vec<ResumeSession>,
) {
    // B6: an unreadable dir is logged, not silently "no sessions".
    let entries = match std::fs::read_dir(project_dir) {
        Ok(e) => e,
        Err(e) => {
            log::warn!(
                "resume scan: cannot read {project_dir:?}: {e} — its sessions are missing from the list"
            );
            return;
        }
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        let cwd = if worktree_mode {
            match scan_first_cwd(&path) {
                Some(c) if std::path::Path::new(&c).is_dir() => Some(c),
                Some(c) => {
                    log::debug!("resume scan: skip {path:?} — worktree cwd gone: {c}");
                    continue;
                }
                None => {
                    log::debug!("resume scan: skip {path:?} — no cwd in jsonl head");
                    continue;
                }
            }
        } else {
            None
        };
        out.push(resume_session_at(&path, cwd));
    }
}

/// One resume-list row for the transcript at `path`.
pub(super) fn resume_session_at(path: &std::path::Path, cwd: Option<String>) -> ResumeSession {
    // Perf A: read again only when the file changed.
    static ROWS: super::scan_cache::Memo<ResumeSession> = super::scan_cache::Memo::new();
    ResumeSession {
        cwd,
        ..ROWS.get(path, |p| read_resume_row(p, None))
    }
}

fn read_resume_row(path: &std::path::Path, cwd: Option<String>) -> ResumeSession {
    let uuid = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("?")
        .to_string();
    let mtime_secs = std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let usage = read_last_context_usage(path);
    // B345: one tail read serves the activity time and the rename.
    let tail = read_tail_text(path, ROW_TAIL);
    ResumeSession {
        uuid,
        // T569 #9: content last-activity, not the unreliable file mtime.
        mtime: tail
            .as_ref()
            .and_then(|(text, _)| parse_last_timestamp_secs(text))
            .unwrap_or(mtime_secs),
        preview: read_first_user_message(path),
        ai_title: tail
            .as_ref()
            .and_then(|(text, start)| parse_tail_custom_title(text, *start))
            .or_else(|| read_head_ai_title(path)),
        cwd,
        context_tokens: usage.as_ref().map(|u| u.tokens),
        model: usage.and_then(|u| u.model),
    }
}

/// How far into a transcript to look for the `ai-title` line, in lines. MEASURED over 150
/// transcripts: first `ai-title` at median line 18, p90 344, max 1814; coverage 400 -> 91%,
/// **800 -> 97%**, 1500 -> 98%. A substring test before any JSON parse keeps the scan cheap.
pub(super) const AI_TITLE_SCAN_LINES: usize = 800;

/// The session's title as a Recent row shows it. B345: the same precedence as `read_resume_state`:
/// the newest `custom-title` record (Claude Code's `/rename`) when there is one, else the title
/// Claude Code generated (`ai-title`). The rename is looked for in the tail only: Claude Code
/// appends it when it is made and again after it (MEASURED: every renamed transcript carried 2-3
/// identical records, the newest a few lines from the end). A row composes the same from the tail
/// it already read (`resume_session_at`); this whole-file form is what the tests pin.
#[cfg(test)]
pub(crate) fn read_ai_title(path: &std::path::Path) -> Option<String> {
    read_tail_custom_title(path).or_else(|| read_head_ai_title(path))
}

/// B345: the newest `custom-title` (`/rename`) record in the last [`ROW_TAIL`] bytes of the
/// transcript at `path`, if any.
pub(crate) fn read_tail_custom_title(path: &std::path::Path) -> Option<String> {
    let (text, start) = read_tail_text(path, ROW_TAIL)?;
    parse_tail_custom_title(&text, start)
}

/// Pure core of [`read_tail_custom_title`]: `text` is a tail that starts at byte `start`.
pub(crate) fn parse_tail_custom_title(text: &str, start: u64) -> Option<String> {
    // A window that starts mid-file starts mid-record: drop that fragment.
    let body = if start > 0 {
        text.split_once('\n').map(|(_, rest)| rest).unwrap_or("")
    } else {
        text
    };
    body.lines().rev().find_map(|line| {
        if !line.contains("\"custom-title\"") {
            return None;
        }
        let v = serde_json::from_str::<serde_json::Value>(line).ok()?;
        match super::state::title_record(&v)? {
            (true, t) => Some(t),
            (false, _) => None,
        }
    })
}

/// The title Claude Code generated for a session, if it wrote one: the first `ai-title` in the
/// head window (it repeats verbatim).
pub(crate) fn read_head_ai_title(path: &std::path::Path) -> Option<String> {
    use std::io::{BufRead, BufReader};
    let file = std::fs::File::open(path).ok()?;
    let reader = BufReader::new(file);
    for (i, line_res) in reader.lines().enumerate() {
        if i >= AI_TITLE_SCAN_LINES {
            break;
        }
        let Ok(line) = line_res else { continue };
        // Cheap gate first: only lines that mention the marker are worth parsing.
        if !line.contains("\"ai-title\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        if v.get("type").and_then(|t| t.as_str()) != Some("ai-title") {
            continue;
        }
        let title = v.get("aiTitle").and_then(|t| t.as_str()).unwrap_or("").trim();
        if !title.is_empty() {
            return Some(title.to_string());
        }
    }
    None
}

pub(crate) fn read_first_user_message(path: &std::path::Path) -> String {
    use std::io::{BufRead, BufReader};
    let Ok(file) = std::fs::File::open(path) else {
        return String::new();
    };
    let reader = BufReader::new(file);
    for (i, line_res) in reader.lines().enumerate() {
        if i > 100 {
            break;
        }
        let Ok(line) = line_res else { continue };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        // claude-code jsonl shapes vary across versions. Try common roles:
        //   {"type": "user", "message": {"content": "..."}}
        //   {"role": "user", "content": [{"type": "text", "text": "..."}]}
        //   {"role": "user", "content": "..."}
        let role = v.get("role").or_else(|| v.get("type")).and_then(|r| r.as_str());
        if role != Some("user") {
            continue;
        }
        if let Some(t) = user_prompt_text(&v) {
            // s712: strip CC wrapper markup, keep the human text. A message that strips to NOTHING
            // (caveat-only boilerplate) is not the prompt: keep scanning, never fall back to raw markup.
            let cleaned = strip_cc_wrapper_markup(&t);
            if cleaned.is_empty() {
                continue;
            }
            return crate::resume::truncate_120(cleaned.trim()); // I0053
        }
    }
    String::new()
}

/// T1879: the text of a user row the operator TYPED - `None` for a slash command
/// (`<command-name>`), a meta row (`isMeta`), a hook's injected text, and a tool result.
pub(crate) fn user_prompt_text(v: &serde_json::Value) -> Option<String> {
    if v.get("isMeta").and_then(|m| m.as_bool()) == Some(true) {
        return None;
    }
    let content = v
        .get("message")
        .and_then(|m| m.get("content"))
        .or_else(|| v.get("content"))?;
    let text = if let Some(s) = content.as_str() {
        s.to_string()
    } else {
        content
            .as_array()?
            .iter()
            .find_map(|blk| blk.get("text").and_then(|t| t.as_str()).map(str::to_string))?
    };
    let head = text.trim_start();
    // A slash command, its printed output (MEASURED s852: "Set model to …" became the title), a
    // bash-mode command's output, or a hook's injected text - none is what the operator asked.
    const NOT_PROMPTS: [&str; 5] = [
        "<local-command-stdout>",
        "<local-command-stderr>",
        "<bash-stdout>",
        "<bash-stderr>",
        "<user-prompt-submit-hook>",
    ];
    if head.contains("<command-name>") || NOT_PROMPTS.iter().any(|p| head.starts_with(p)) {
        return None;
    }
    Some(text)
}

/// T1879: what the Resume dialog says about one session beyond its title.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ResumeStats {
    pub uuid: String,
    /// Prompts the operator typed (slash commands, tool results and meta rows are not turns).
    pub turns: u32,
    /// The newest model an assistant row names. `None` = no assistant reply yet.
    pub model: Option<String>,
    /// The newest message (a prompt or a reply's text), cleaned and cut like every row (truncate_120).
    pub last_message: Option<String>,
    pub size_bytes: u64,
}

/// T1879: turns, model and last message from the whole transcript. Pure.
pub(crate) fn resume_stats_from_jsonl(text: &str) -> (u32, Option<String>, Option<String>) {
    let mut turns = 0u32;
    let mut model: Option<String> = None;
    let mut last: Option<String> = None;
    for line in text.lines() {
        let line = line.trim();
        // Cheap gate: only user and assistant rows are parsed.
        if !(line.contains("\"user\"") || line.contains("\"assistant\"")) {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        match v.get("type").and_then(|t| t.as_str()) {
            Some("user") => {
                if let Some(t) = user_prompt_text(&v) {
                    let cleaned = strip_cc_wrapper_markup(&t);
                    if !cleaned.is_empty() {
                        turns += 1;
                        last = Some(cleaned);
                    }
                }
            }
            Some("assistant") => {
                let msg = v.get("message");
                if let Some(m) = msg.and_then(|m| m.get("model")).and_then(|m| m.as_str()) {
                    if !m.is_empty() && !m.starts_with('<') {
                        model = Some(m.to_string());
                    }
                }
                if let Some(arr) = msg.and_then(|m| m.get("content")).and_then(|c| c.as_array()) {
                    if let Some(t) = arr
                        .iter()
                        .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))
                        .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                        .map(strip_cc_wrapper_markup)
                        .rfind(|t| !t.is_empty())
                    {
                        last = Some(t);
                    }
                }
            }
            _ => {}
        }
    }
    (turns, model, last.map(|t| crate::resume::truncate_120(&t)))
}

/// T1879: the Resume dialog's per-row stats. `items` = (the transcript's folder, session uuid). An
/// unreadable file is left out (no stats), never reported as zero.
#[tauri::command]
pub async fn resume_session_stats(items: Vec<(String, String)>) -> Result<Vec<ResumeStats>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        items
            .into_iter()
            .filter_map(|(dir, uuid)| {
                let path = transcript_path(&dir, &uuid).ok()?;
                let size_bytes = std::fs::metadata(&path).ok()?.len();
                let text = std::fs::read_to_string(&path).ok()?;
                let (turns, model, last_message) = resume_stats_from_jsonl(&text);
                Some(ResumeStats {
                    uuid,
                    turns,
                    model,
                    last_message,
                    size_bytes,
                })
            })
            .collect()
    })
    .await
    .map_err(|e| format!("resume stats: {e}"))
}

/// s712: make a preview human. Drops `<local-command-caveat>` blocks WHOLE, strips other CC wrapper
/// tags keeping their inner text, collapses whitespace. Unknown/unclosed tags degrade gracefully.
pub(crate) fn strip_cc_wrapper_markup(t: &str) -> String {
    let mut s = t.to_string();
    // 1) remove complete <local-command-caveat>…</local-command-caveat> blocks (boilerplate)
    while let Some(start) = s.find("<local-command-caveat>") {
        let close = "</local-command-caveat>";
        if let Some(end) = s[start..].find(close) {
            s.replace_range(start..start + end + close.len(), " ");
        } else {
            // unclosed caveat: everything from the tag on is boilerplate
            s.truncate(start);
            break;
        }
    }
    // 2) strip remaining tags, keep inner text (char-boundary-safe: work on indices from find())
    let mut out = String::with_capacity(s.len());
    let mut rest = s.as_str();
    while let Some(lt) = rest.find('<') {
        out.push_str(&rest[..lt]);
        match rest[lt..].find('>') {
            Some(gt) => rest = &rest[lt + gt + 1..],
            None => {
                rest = "";
            }
        }
    }
    out.push_str(rest);
    // 3) collapse whitespace
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod worktree_keys_tests {
    //! B6: worktree aggregation for ABSOLUTE working_dirs (user-added projects).
    use super::{worktree_match_keys, worktree_project_dir_matches};

    #[test]
    fn a_relative_working_dir_derives_root_and_rel_as_before() {
        // Behaviour-preservation guard for registry agents (the branch that already worked).
        let keys = worktree_match_keys("projects/alpha", "C:\\Repo\\projects\\alpha");
        let (root, rel) = keys.expect("relative dirs must still derive keys");
        assert_eq!(rel, "projects-alpha");
        assert_eq!(root, "C--Repo");
    }

    #[test]
    fn the_derived_keys_match_a_real_worktree_project_dir_name() {
        // End-to-end on the shape CC actually writes:
        //   <root>--claude-worktrees-<name>-<rel>
        let (root, rel) = worktree_match_keys("projects/alpha", "C:\\Repo\\projects\\alpha").unwrap();
        assert!(worktree_project_dir_matches(
            "C--Repo--claude-worktrees-alpha-1785742864-projects-alpha",
            &root,
            &rel
        ));
        assert!(!worktree_project_dir_matches(
            "C--Repo-projects-alpha",
            &root,
            &rel
        ));
        assert!(
            !worktree_project_dir_matches("D--Other--claude-worktrees-x-projects-alpha", &root, &rel),
            "a different repo root must not be aggregated"
        );
    }

    #[test]
    fn an_absolute_working_dir_derives_the_same_keys_via_the_repo_root_on_disk() {
        // THE B6 FIX, against this very checkout (a worktree carries `.git` as a FILE).
        let here = std::env::current_dir().expect("cwd");
        let root = super::find_repo_root(&here)
            .expect("the test runs inside a git checkout — .git must be found walking up");
        let abs = here.to_string_lossy().to_string();
        let keys = worktree_match_keys(&abs, &abs);
        let (sanitized_root, sanitized_rel) =
            keys.expect("an absolute working dir inside a checkout MUST derive worktree keys");
        assert!(!sanitized_root.is_empty());
        assert!(!sanitized_rel.is_empty());
        // The halves must reconstruct the full sanitized path, or the dir-name match never fires.
        let full = super::sanitize_claude_project_dir(&abs);
        assert_eq!(full, format!("{sanitized_root}-{sanitized_rel}"));
        assert!(here.starts_with(&root));
    }

    #[test]
    fn a_path_that_is_its_own_repo_root_declines_rather_than_matching_everything() {
        let root = super::find_repo_root(&std::env::current_dir().unwrap()).unwrap();
        let s = root.to_string_lossy().to_string();
        assert_eq!(
            worktree_match_keys(&s, &s),
            None,
            "with no per-agent suffix, any project dir would match — aggregation must decline"
        );
    }

    #[test]
    fn an_absolute_path_outside_any_checkout_declines_cleanly() {
        let outside = if cfg!(windows) { "C:\\" } else { "/" };
        assert_eq!(worktree_match_keys(outside, outside), None);
    }
}

#[cfg(test)]
mod last_model_tests {
    //! s811: the resume banner reads the session's real model from the transcript tail.
    use super::parse_last_model;

    #[test]
    fn takes_the_last_real_model() {
        let c = r#"{"message":{"model":"claude-opus-4-8"}}
{"message":{"model":"claude-fable-5[1m]"}}"#;
        assert_eq!(parse_last_model(c).as_deref(), Some("claude-fable-5[1m]"));
    }

    #[test]
    fn skips_the_synthetic_stamp() {
        let c = r#"{"message":{"model":"claude-fable-5"}}
{"message":{"model":"<synthetic>"}}"#;
        assert_eq!(parse_last_model(c).as_deref(), Some("claude-fable-5"));
    }

    #[test]
    fn none_when_absent_or_only_synthetic() {
        assert_eq!(parse_last_model("{\"type\":\"user\"}"), None);
        assert_eq!(parse_last_model(r#"{"message":{"model":"<synthetic>"}}"#), None);
    }
}

#[cfg(test)]
mod preview_markup_tests {
    //! s712: picker previews must not show raw claude-code wrapper markup to the user.
    use super::strip_cc_wrapper_markup;

    #[test]
    fn caveat_block_is_dropped_whole() {
        let t = "<local-command-caveat>Caveat: The messages below were generated by the user \
                 while running local commands.</local-command-caveat>  <command-message>rutyna-rano</command-message>";
        assert_eq!(strip_cc_wrapper_markup(t), "rutyna-rano");
    }

    #[test]
    fn unclosed_caveat_truncates_to_nothing_and_caller_falls_back() {
        let t = "<local-command-caveat>Caveat: Th";
        assert_eq!(strip_cc_wrapper_markup(t), "");
    }

    #[test]
    fn command_name_and_args_keep_inner_text() {
        let t = "<command-name>/continue</command-name> <command-args>harness</command-args>";
        assert_eq!(strip_cc_wrapper_markup(t), "/continue harness");
    }

    #[test]
    fn plain_text_untouched_and_whitespace_collapsed() {
        assert_eq!(
            strip_cc_wrapper_markup("Hello,  how   are   you?"),
            "Hello, how are you?"
        );
    }

    #[test]
    fn diacritics_survive_tag_stripping() {
        let t = "<command-message>bateau jaune — un essai</command-message>";
        assert_eq!(strip_cc_wrapper_markup(t), "bateau jaune — un essai");
    }
}

#[cfg(test)]
mod ai_title_tests {
    //! s790 - the session label. Fixtures use the REAL line shape, copied from a transcript:
    //!   {"type": "ai-title", "aiTitle": "Launcher audit and tests on the new models", "sessionId": "…"}
    use super::{read_ai_title, AI_TITLE_SCAN_LINES};
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    fn write(lines: &[String]) -> std::path::PathBuf {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("lct-aititle-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.jsonl");
        std::fs::write(&path, lines.join("\n")).unwrap();
        path
    }

    const REAL: &str = r#"{"type": "ai-title", "aiTitle": "Launcher audit and tests on the new models", "sessionId": "bb1b4e4f-e132-41e5-922a-237dbcbc3ce3"}"#;

    #[test]
    fn reads_the_real_line_shape() {
        let p = write(&[
            r#"{"type":"user","message":{"content":"Hi"}}"#.to_string(),
            REAL.to_string(),
        ]);
        assert_eq!(
            read_ai_title(&p).as_deref(),
            Some("Launcher audit and tests on the new models")
        );
    }

    #[test]
    fn absent_title_is_none_not_an_empty_label() {
        let p = write(&[r#"{"type":"user","message":{"content":"Hi"}}"#.to_string()]);
        assert_eq!(
            read_ai_title(&p),
            None,
            "no title on disk must fall back, not blank the row"
        );
    }

    #[test]
    fn an_empty_or_whitespace_title_is_rejected() {
        for bad in [
            r#"{"type":"ai-title","aiTitle":""}"#,
            r#"{"type":"ai-title","aiTitle":"   "}"#,
        ] {
            let p = write(&[bad.to_string()]);
            assert_eq!(
                read_ai_title(&p),
                None,
                "blank title must not win over the preview"
            );
        }
    }

    #[test]
    fn a_line_merely_mentioning_the_marker_is_not_a_title() {
        // The cheap substring gate lets this through; the type check must reject it.
        let p =
            write(&[r#"{"type":"user","message":{"content":"what is \"ai-title\" anyway"}}"#.to_string()]);
        assert_eq!(read_ai_title(&p), None);
    }

    #[test]
    fn first_hit_wins_and_repeats_are_identical_in_practice() {
        // A title repeats verbatim (measured), so the first hit is the current one.
        let p = write(&[REAL.to_string(), REAL.to_string(), REAL.to_string()]);
        assert_eq!(
            read_ai_title(&p).as_deref(),
            Some("Launcher audit and tests on the new models")
        );
    }

    fn custom(t: &str) -> String {
        format!(r#"{{"type":"custom-title","customTitle":"{t}","sessionId":"s"}}"#)
    }

    /// B345: a renamed session shows its rename in the Recent row, as its pane does.
    #[test]
    fn a_rename_wins_over_the_generated_title() {
        let p = write(&[
            r#"{"type":"user","message":{"content":"Hi"}}"#.to_string(),
            REAL.to_string(),
            custom("alpha renamed"),
            REAL.to_string(),
        ]);
        assert_eq!(read_ai_title(&p).as_deref(), Some("alpha renamed"));
    }

    #[test]
    fn the_newest_rename_wins() {
        let p = write(&[REAL.to_string(), custom("Old name"), custom("New name")]);
        assert_eq!(read_ai_title(&p).as_deref(), Some("New name"));
    }

    #[test]
    fn a_blank_rename_does_not_hide_the_generated_title() {
        let p = write(&[REAL.to_string(), custom("  ")]);
        assert_eq!(
            read_ai_title(&p).as_deref(),
            Some("Launcher audit and tests on the new models")
        );
    }

    /// The rename is re-appended near the end: found there even far past the head window.
    #[test]
    fn a_rename_in_the_tail_of_a_long_transcript_is_found() {
        let mut lines = vec![REAL.to_string()];
        lines.extend(
            (0..AI_TITLE_SCAN_LINES + 50).map(|_| r#"{"type":"user","message":{"content":"x"}}"#.to_string()),
        );
        lines.push(custom("beta renamed"));
        let p = write(&lines);
        assert_eq!(read_ai_title(&p).as_deref(), Some("beta renamed"));
    }

    /// A tail that starts mid-file starts mid-record: its first line is dropped unread, even when
    /// it happens to parse; a tail from byte 0 keeps it.
    #[test]
    fn a_tail_fragment_is_not_taken_for_a_rename() {
        let text = format!("{}\n{}\n", custom("cut off"), REAL);
        assert_eq!(super::parse_tail_custom_title(&text, 100), None);
        assert_eq!(
            super::parse_tail_custom_title(&text, 0).as_deref(),
            Some("cut off")
        );
    }

    #[test]
    fn stops_at_the_scan_window_instead_of_reading_a_19mb_file() {
        let mut lines: Vec<String> = (0..AI_TITLE_SCAN_LINES + 50)
            .map(|_| r#"{"type":"user","message":{"content":"x"}}"#.to_string())
            .collect();
        lines.push(REAL.to_string()); // beyond the window
        let p = write(&lines);
        assert_eq!(
            read_ai_title(&p),
            None,
            "a title past the measured window degrades to the preview — it must not cost a full read"
        );
    }
}

// Moved from lib.rs's test module (s829): a module's tests belong with the module.
#[cfg(test)]
mod cwd_and_timestamp_tests {
    use super::*;

    #[test]
    fn parse_first_cwd_unescapes_windows_path() {
        let line = r#"{"type":"user","cwd":"C:\\Repo\\.claude\\worktrees\\alpha-123\\projects\\alpha","sessionId":"x"}"#;
        assert_eq!(
            parse_first_cwd(line).as_deref(),
            Some(r"C:\Repo\.claude\worktrees\alpha-123\projects\alpha")
        );
        assert_eq!(parse_first_cwd(r#"{"type":"user","text":"no cwd here"}"#), None);
        assert_eq!(parse_first_cwd(r#"{"cwd":""}"#), None);
        // Unix-style path passes through (with `\/` unescape tolerance).
        assert_eq!(
            parse_first_cwd(r#"{"cwd":"/srv/u/Repo/projects/a2"}"#).as_deref(),
            Some("/srv/u/Repo/projects/a2")
        );
        // A POSIX path containing a quote (encoded \") must NOT truncate at the escaped quote.
        assert_eq!(
            parse_first_cwd(r#"{"cwd":"/srv/u/a\"b/proj","sessionId":"x"}"#).as_deref(),
            Some(r#"/srv/u/a"b/proj"#)
        );
        // Unterminated value (head-chunk boundary cut mid-string) → None, no panic.
        assert_eq!(parse_first_cwd(r#"{"cwd":"/srv/u/incomplete"#), None);
    }

    #[test]
    fn worktree_project_dir_matching_is_root_and_rel_scoped() {
        let root = "C--Repo";
        let rel = "projects-alpha";
        // Real worktree dir for this agent → match.
        assert!(worktree_project_dir_matches(
            "C--Repo--claude-worktrees-alpha-1781199812-projects-alpha",
            root,
            rel
        ));
        // Nested worktree-in-worktree path → still this agent's sessions.
        assert!(worktree_project_dir_matches(
            "C--Repo--claude-worktrees-alpha-1781177973--claude-worktrees-alpha-1781188453-projects-alpha",
            root,
            rel
        ));
        // The agent's own MAIN dir (no worktree marker) → no match (scanned separately).
        assert!(!worktree_project_dir_matches("C--Repo-projects-alpha", root, rel));
        // A DIFFERENT repo root ending with the same rel (the old D: checkout) → no match.
        assert!(!worktree_project_dir_matches(
            "D--mock-old-checkout-projects-alpha",
            root,
            rel
        ));
        // Same root+marker but a DIFFERENT agent rel → no match.
        assert!(!worktree_project_dir_matches(
            "C--Repo--claude-worktrees-repo-123-projects-workspace",
            root,
            rel
        ));
    }

    #[test]
    fn collect_resume_sessions_worktree_mode_skips_pruned_cwd() {
        let dir = std::env::temp_dir().join(format!("lc-resume-wt-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Live cwd = temp dir itself (exists); pruned cwd = nonexistent path.
        let live_cwd = std::env::temp_dir().to_string_lossy().replace('\\', "\\\\");
        std::fs::write(
            dir.join("aaaa.jsonl"),
            format!(r#"{{"type":"user","cwd":"{live_cwd}","timestamp":"2026-06-11T10:00:00Z","message":{{"role":"user","content":"hi"}}}}"#),
        )
        .unwrap();
        std::fs::write(
            dir.join("bbbb.jsonl"),
            r#"{"type":"user","cwd":"C:\\no\\such\\worktree\\path-xyz","timestamp":"2026-06-11T11:00:00Z"}"#,
        )
        .unwrap();
        let mut out = Vec::new();
        collect_resume_sessions(&dir, true, &mut out);
        assert_eq!(out.len(), 1, "pruned-cwd session must be dropped");
        assert_eq!(out[0].uuid, "aaaa");
        assert!(out[0].cwd.is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    // T569 #9 - resume-list age from content timestamp, not file mtime.
    #[test]
    fn parse_last_timestamp_picks_last_and_orders_chronologically() {
        let early = parse_last_timestamp_secs(r#"{"timestamp":"2026-05-05T11:01:14.104Z"}"#).unwrap();
        let late = parse_last_timestamp_secs(r#"{"timestamp":"2026-05-21T23:14:33.943Z"}"#).unwrap();
        assert!(late > early, "later ISO → larger epoch secs");
        // Multi-line jsonl: the LAST timestamp (newest activity) must win.
        let multi =
            "{\"timestamp\":\"2026-05-05T11:01:14.104Z\"}\n{\"timestamp\":\"2026-05-21T23:14:33.943Z\"}\n";
        assert_eq!(parse_last_timestamp_secs(multi), Some(late));
    }

    #[test]
    fn parse_last_timestamp_none_when_absent_or_malformed() {
        assert_eq!(parse_last_timestamp_secs("{\"role\":\"user\"}"), None);
        assert_eq!(parse_last_timestamp_secs("no json here"), None);
        assert_eq!(parse_last_timestamp_secs(r#"{"timestamp":"not-a-date"}"#), None);
    }

    #[test]
    fn truncate_120_caps_long_strings() {
        assert_eq!(crate::resume::truncate_120("hello"), "hello");
        let long = "a".repeat(130);
        let out = crate::resume::truncate_120(&long);
        assert!(out.ends_with('…'));
        assert_eq!(out.chars().count(), 118); // 117 kept + ellipsis
    }
}

// T1710 (s829): a resumed session's `+tok` dividers need the assistant line's `message.usage`.
#[cfg(test)]
mod usage_parse_tests {
    use super::*;

    fn parse_lines(lines: &[&str]) -> Vec<crate::TranscriptMessage> {
        // one folder per call: two tests with the same line count ran in parallel into one file
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("lc-usage-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.jsonl");
        std::fs::write(&path, lines.join("\n")).unwrap();
        let out = parse_transcript_file(&path).expect("parse");
        let _ = std::fs::remove_dir_all(&dir);
        out
    }

    #[test]
    fn assistant_usage_is_parsed_as_fresh_tokens() {
        let msgs = parse_lines(&[
            r#"{"type":"assistant","timestamp":"2026-09-12T10:00:00.000Z","message":{"role":"assistant","content":[{"type":"text","text":"hi"}],"usage":{"input_tokens":100,"cache_creation_input_tokens":900,"cache_read_input_tokens":50000,"output_tokens":7}}}"#,
        ]);
        assert_eq!(msgs.len(), 1);
        // fresh = input + cache_creation; the CACHE READ (50 000) is not growth.
        assert_eq!(msgs[0].usage_fresh_tokens, Some(1000));
    }

    #[test]
    fn b69_thinking_duration_is_carried_from_the_assistant_line() {
        // the shape Claude Code 2.1.287+ writes: the duration on the record of the thinking block
        let msgs = parse_lines(&[
            r#"{"type":"assistant","thinkingDurationMs":6723,"apiBlockIndex":0,"message":{"id":"m1","role":"assistant","content":[{"type":"thinking","thinking":"hm","signature":"s"}]}}"#,
            r#"{"type":"assistant","apiBlockIndex":1,"message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"a"}]}}"#,
            r#"{"type":"user","thinkingDurationMs":5,"message":{"role":"user","content":[{"type":"text","text":"q"}]}}"#,
        ]);
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[0].thinking_duration_ms, Some(6723));
        assert_eq!(msgs[1].thinking_duration_ms, None, "a record without the field");
        assert_eq!(
            msgs[2].thinking_duration_ms, None,
            "only assistant lines carry it"
        );
    }

    #[test]
    fn a_user_line_and_a_usage_less_assistant_line_carry_none() {
        let msgs = parse_lines(&[
            r#"{"type":"user","timestamp":"2026-09-12T10:00:00.000Z","message":{"role":"user","content":[{"type":"text","text":"q"}]}}"#,
            r#"{"type":"assistant","timestamp":"2026-09-12T10:00:01.000Z","message":{"role":"assistant","content":[{"type":"text","text":"a"}]}}"#,
            r#"{"type":"assistant","timestamp":"2026-09-12T10:00:02.000Z","message":{"role":"assistant","content":[{"type":"text","text":"b"}],"usage":{"input_tokens":0,"cache_creation_input_tokens":0}}}"#,
        ]);
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[0].usage_fresh_tokens, None, "a user line has no usage");
        assert_eq!(
            msgs[1].usage_fresh_tokens, None,
            "absent usage is None, not Some(0)"
        );
        assert_eq!(
            msgs[2].usage_fresh_tokens, None,
            "a zero-sum usage is None, not Some(0)"
        );
    }
}

// ── s837 points 21 / 19 / 20 - the state a RESUMED pane must restore from history ────────────
//
// A pane rebuilt from a REPLAY WINDOW lost history facts. MEASURED on
// `tests/fixtures/resume-session-s837.jsonl` (1070 entries):
//
//   * the finished subagents' `<task-notification>` records sit at entries 305, 470, 662 - outside
//     the newest-400 window parsed, so the tray kept their clocks ticking (point 19);
//   * the last turn-state entry is `system/turn_duration` - the last turn WAS closed, and nothing
//     told the frontend (point 21: the first heartbeat read as a turn in progress).
//
// This scan reads the WHOLE file once, off the UI thread, and returns only those facts.

// B276 (owner report 2026-10-22: a resume did not say how much context the session carried, so he
// could not tell how much `--resume` would read again): each resumable row carries the last
// main-thread usage record's figure, read from a bounded tail.
#[cfg(test)]
mod context_usage_tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    fn write(name: &str, body: &str) -> std::path::PathBuf {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("lc-b276-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, body).unwrap();
        path
    }

    fn assistant(model: &str, input: u64, creation: u64, read: u64) -> String {
        format!(
            r#"{{"type":"assistant","timestamp":"2026-10-22T10:00:00.000Z","message":{{"id":"m","role":"assistant","model":"{model}","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":{input},"cache_creation_input_tokens":{creation},"cache_read_input_tokens":{read},"output_tokens":99}}}}}}"#
        )
    }

    #[test]
    fn the_last_main_thread_usage_record_counts_output_excluded() {
        let body = [
            r#"{"type":"user","message":{"role":"user","content":"hi"}}"#.to_string(),
            assistant("claude-opus-5-5", 10, 100, 1000),
            assistant("claude-opus-5-5", 3, 2_000, 410_000),
            // a subagent's record inside the main file is not the main context
            r#"{"type":"assistant","isSidechain":true,"message":{"model":"claude-haiku-5-5","usage":{"input_tokens":5,"cache_read_input_tokens":7}}}"#.to_string(),
            // Claude Code's resume row ("No response requested."): zeros, a local row
            r#"{"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":"No response requested."}],"usage":{"input_tokens":0,"output_tokens":0,"cache_creation_input_tokens":0,"cache_read_input_tokens":0}}}"#.to_string(),
            r#"{"type":"api-request","message":{"role":"assistant","usage":{"input_tokens":1}},"type2":"assistant"}"#.to_string(),
        ]
        .join("\n");
        assert_eq!(
            parse_last_context_usage(&body),
            Some(ContextUsage {
                tokens: 412_003,
                model: Some("claude-opus-5-5".into())
            })
        );
        let p = write("a.jsonl", &body);
        assert_eq!(read_last_context_usage(&p).map(|u| u.tokens), Some(412_003));
    }

    #[test]
    fn a_transcript_without_usage_gives_none_not_zero() {
        let p = write(
            "b.jsonl",
            r#"{"type":"user","message":{"role":"user","content":"hi"}}
{"type":"assistant","message":{"model":"<synthetic>","usage":{"input_tokens":0,"cache_read_input_tokens":0}}}"#,
        );
        assert_eq!(read_last_context_usage(&p), None);
        assert_eq!(read_last_context_usage(&write("c.jsonl", "")), None);
    }

    #[test]
    fn the_read_stays_inside_the_windows_and_widens_only_when_needed() {
        // a usage record at the head, then 6 KB of records without usage
        let filler = r#"{"type":"user","message":{"role":"user","content":"filler line of some length"}}"#;
        let mut body = assistant("claude-opus-5-5", 1, 2, 3);
        while body.len() < 6 * 1024 {
            body.push('\n');
            body.push_str(filler);
        }
        let p = write("d.jsonl", &body);
        assert_eq!(
            read_last_context_usage_within(&p, &[512, 2048]),
            None,
            "a record beyond the last window is not looked for: the read is bounded"
        );
        assert_eq!(
            read_last_context_usage_within(&p, &[512, 64 * 1024]).map(|u| u.tokens),
            Some(6),
            "a wider window that reaches the file's start finds it"
        );
    }

    #[test]
    fn a_window_cut_mid_record_does_not_parse_the_fragment() {
        // the last record is longer than the window: its tail alone must not be read as a record
        let rec = assistant("claude-opus-5-5", 1, 1, 1);
        let p = write("e.jsonl", &format!("{}\n{rec}", "x".repeat(200)));
        let cut = (rec.len() - 40) as u64;
        assert_eq!(read_last_context_usage_within(&p, &[cut]), None);
        assert_eq!(
            read_last_context_usage_within(&p, &[cut, 4096]).map(|u| u.tokens),
            Some(3)
        );
    }

    #[test]
    fn each_resumable_row_carries_the_figure_and_its_model() {
        let p = write("aaaa.jsonl", &[
            r#"{"type":"user","timestamp":"2026-10-22T09:00:00Z","message":{"role":"user","content":"hi"}}"#.to_string(),
            assistant("claude-opus-5-5", 3, 2_000, 410_000),
        ].join("\n"));
        let row = resume_session_at(&p, None);
        assert_eq!(row.context_tokens, Some(412_003));
        assert_eq!(row.model.as_deref(), Some("claude-opus-5-5"));
        let empty = resume_session_at(
            &write("bbbb.jsonl", r#"{"type":"user","message":{"content":"hi"}}"#),
            None,
        );
        assert_eq!(empty.context_tokens, None);
        assert_eq!(empty.model, None);
    }
}
