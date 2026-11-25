// File-tree + file IO commands (split out of lib.rs, s278): gitignore-aware tree, the palette's flat
// file list, sandboxed read/write, and a read-only PREVIEW path (T569 #3) that may reach outside the root.

use crate::agents::load_agents_config;
use crate::path::resolve_working_dir;
use serde::Serialize;
use std::path::{Path, PathBuf};

// ---------------------------------------------------------------------------
// File tree for the agent's working dir. Shallow (first level): the frontend asks for children on
// expand, so boot never walks the whole repo.
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct TreeNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub has_children: bool,
    /// Populated when read_file_tree is called on this path explicitly.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<TreeNode>>,
}

/// B407: async + `spawn_blocking` (it canonicalizes and lists a folder of an arbitrary root: the threading gate).
#[tauri::command]
pub(crate) async fn read_file_tree(
    agent_id: String,
    sub_path: Option<String>,
    app: tauri::AppHandle,
) -> Result<TreeNode, String> {
    tauri::async_runtime::spawn_blocking(move || read_file_tree_blocking(agent_id, sub_path, app))
        .await
        .map_err(|e| format!("read_file_tree: task join failed: {e}"))?
}

fn read_file_tree_blocking(
    agent_id: String,
    sub_path: Option<String>,
    app: tauri::AppHandle,
) -> Result<TreeNode, String> {
    let agents = load_agents_config(&app)?;
    let agent = agents
        .iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("unknown agent: {agent_id}"))?;
    let root = resolve_working_dir(&agent.working_dir);
    let target = match sub_path {
        Some(sub) if !sub.is_empty() => root.join(sub),
        _ => root.clone(),
    };
    // Canonicalize BEFORE the containment check: `Path::starts_with` does not resolve `..`, so
    // `root.join("../../etc")` would pass a naive check. Same guard as `read_file`/`write_file`.
    let canon_root = root
        .canonicalize()
        .map_err(|e| format!("canonicalize root {root:?}: {e}"))?;
    let canon_target = target
        .canonicalize()
        .map_err(|e| format!("canonicalize {target:?}: {e}"))?;
    if !canon_target.starts_with(&canon_root) {
        return Err("path escapes agent root".into());
    }
    scan_tree(&canon_target, &canon_root, true)
}

/// s825 F6: `.hidden(false)` keeps dotfiles like `.claude/` visible but also admits the `.git` of
/// NESTED repos (the VCS rule skips only the root's), so both walkers prune those directory names.
pub(crate) fn is_pruned_dir_name(name: &str) -> bool {
    name == ".git" || name == "node_modules"
}

/// `WalkBuilder::filter_entry` predicate — false prunes the whole subtree. Depth 0 is the walk
/// root itself and must always be kept (a walk rooted INSIDE `.git` would otherwise yield nothing).
fn keep_entry(entry: &ignore::DirEntry) -> bool {
    if entry.depth() == 0 {
        return true;
    }
    if !entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
        return true;
    }
    !entry
        .file_name()
        .to_str()
        .map(is_pruned_dir_name)
        .unwrap_or(false)
}

pub(crate) fn scan_tree(
    target: &std::path::Path,
    root: &std::path::Path,
    include_children: bool,
) -> Result<TreeNode, String> {
    let is_dir = target.is_dir();
    let rel_path = target
        .strip_prefix(root)
        .unwrap_or(target)
        .to_string_lossy()
        .replace('\\', "/");
    let name = target
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| ".".into());

    let mut node = TreeNode {
        name,
        path: rel_path,
        is_dir,
        has_children: false,
        children: None,
    };

    if is_dir {
        let mut children: Vec<TreeNode> = vec![];
        let walker = ignore::WalkBuilder::new(target)
            .max_depth(Some(1))
            .hidden(false)
            .git_ignore(true)
            .git_exclude(true)
            .filter_entry(keep_entry)
            .build();
        for entry in walker.flatten() {
            let entry_path = entry.path();
            if entry_path == target {
                continue;
            }
            let child_is_dir = entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false);
            let child_rel = entry_path
                .strip_prefix(root)
                .unwrap_or(entry_path)
                .to_string_lossy()
                .replace('\\', "/");
            let child_name = entry_path
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            children.push(TreeNode {
                name: child_name,
                path: child_rel,
                is_dir: child_is_dir,
                has_children: child_is_dir,
                children: None,
            });
        }
        children.sort_by(|a, b| match (a.is_dir, b.is_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        });
        node.has_children = !children.is_empty();
        if include_children {
            node.children = Some(children);
        }
    }
    Ok(node)
}

// ---------------------------------------------------------------------------
// Flat file list for the command palette: same ignore rules as read_file_tree, one shot up to a cap,
// so the UI can fuzzy-match without recursive calls.
// ---------------------------------------------------------------------------

pub(crate) const LIST_FILES_LIMIT: usize = 5000;

/// B407: async + `spawn_blocking` (it walks a whole project tree, up to 5000 files: the threading gate).
#[tauri::command]
pub(crate) async fn list_files(agent_id: String, app: tauri::AppHandle) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || list_files_blocking(agent_id, app))
        .await
        .map_err(|e| format!("list_files: task join failed: {e}"))?
}

fn list_files_blocking(agent_id: String, app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let agents = load_agents_config(&app)?;
    let agent = agents
        .iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("unknown agent: {agent_id}"))?;
    let root = resolve_working_dir(&agent.working_dir);
    Ok(list_files_in(&root))
}

/// The walk behind `list_files`, without the Tauri handle so tests can drive it on a temp tree.
pub(crate) fn list_files_in(root: &std::path::Path) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .git_ignore(true)
        .git_exclude(true)
        .filter_entry(keep_entry)
        .build();
    for entry in walker.flatten() {
        let is_file = entry.file_type().map(|ft| ft.is_file()).unwrap_or(false);
        if !is_file {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(root)
            .unwrap_or_else(|_| entry.path())
            .to_string_lossy()
            .replace('\\', "/");
        out.push(rel);
        if out.len() >= LIST_FILES_LIMIT {
            break;
        }
    }
    out.sort();
    out
}

/// Read file contents (UTF-8) within the agent's root.
/// B407: async + `spawn_blocking` (it reads a whole file, up to 2 MB: the threading gate).
#[tauri::command]
pub(crate) async fn read_file(
    agent_id: String,
    sub_path: String,
    app: tauri::AppHandle,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_file_blocking(agent_id, sub_path, app))
        .await
        .map_err(|e| format!("read_file: task join failed: {e}"))?
}

fn read_file_blocking(agent_id: String, sub_path: String, app: tauri::AppHandle) -> Result<String, String> {
    let agents = load_agents_config(&app)?;
    let agent = agents
        .iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("unknown agent: {agent_id}"))?;
    let root = resolve_working_dir(&agent.working_dir);
    let target = root.join(&sub_path);
    let canon = target
        .canonicalize()
        .map_err(|e| format!("canonicalize {target:?}: {e}"))?;
    let canon_root = root
        .canonicalize()
        .map_err(|e| format!("canonicalize root {root:?}: {e}"))?;
    if !canon.starts_with(&canon_root) {
        return Err("path escapes agent root".into());
    }
    // Refuse binary-ish files to avoid UI explosion (very simple heuristic).
    let metadata = std::fs::metadata(&canon).map_err(|e| format!("metadata: {e}"))?;
    if metadata.len() > 2 * 1024 * 1024 {
        return Err(format!("file too large: {} bytes (>2MB cap)", metadata.len()));
    }
    std::fs::read_to_string(&canon).map_err(|e| format!("read {canon:?}: {e}"))
}

/// Write file contents (UTF-8) within the agent's root.
/// B407: async + `spawn_blocking` (it writes a whole file: the threading gate).
#[tauri::command]
pub(crate) async fn write_file(
    agent_id: String,
    sub_path: String,
    contents: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    // Taken BEFORE the hop to a worker, so it follows the order the calls arrived in.
    let seq = WRITE_SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || write_file_blocking(agent_id, sub_path, contents, app, seq))
        .await
        .map_err(|e| format!("write_file: task join failed: {e}"))?
}

/// B407 review: `write_file` runs on blocking workers now, so two saves of one file fired without
/// waiting (ProjectSettingsDialog does) could land in either order and leave the OLDER contents on
/// disk. Each call takes a ticket on arrival; writes run one at a time, and a write whose path
/// already holds a NEWER ticket's contents is dropped (the newer contents are what the user saved
/// last). Residual: Tauri polls two command futures in the order the runtime schedules them, which
/// is arrival order in practice but not a guarantee; a caller that needs strict order awaits.
static WRITE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static WRITTEN: std::sync::Mutex<std::collections::BTreeMap<PathBuf, u64>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

/// Run `write` for ticket `seq` unless `key` already holds a newer ticket's write. Serialised by
/// the map's lock; a failed write records nothing.
pub(crate) fn write_in_order(
    written: &std::sync::Mutex<std::collections::BTreeMap<PathBuf, u64>>,
    key: PathBuf,
    seq: u64,
    write: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let mut map = written.lock().unwrap_or_else(|p| p.into_inner());
    if map.get(&key).is_some_and(|&done| done > seq) {
        return Ok(());
    }
    write()?;
    map.insert(key, seq);
    Ok(())
}

fn write_file_blocking(
    agent_id: String,
    sub_path: String,
    contents: String,
    app: tauri::AppHandle,
    seq: u64,
) -> Result<(), String> {
    let agents = load_agents_config(&app)?;
    let agent = agents
        .iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("unknown agent: {agent_id}"))?;
    let root = resolve_working_dir(&agent.working_dir);
    let target = root.join(&sub_path);
    let canon_root = root
        .canonicalize()
        .map_err(|e| format!("canonicalize root {root:?}: {e}"))?;
    // Canonicalize the parent: the file itself may not exist yet.
    let parent = target
        .parent()
        .ok_or_else(|| "target has no parent".to_string())?;
    let canon_parent = parent
        .canonicalize()
        .map_err(|e| format!("canonicalize parent {parent:?}: {e}"))?;
    if !canon_parent.starts_with(&canon_root) {
        return Err("path escapes agent root".into());
    }
    let key = match target.file_name() {
        Some(name) => canon_parent.join(name),
        None => target.clone(),
    };
    write_in_order(&WRITTEN, key, seq, || {
        crate::atomic_write::write_atomic(&target, contents).map_err(|e| format!("write {target:?}: {e}"))
    })?;
    // B373 review: the in-app editor can save the live agents-config.yaml (a project rooted at its
    // folder); a same-length save within one timestamp tick would slip past the cache's stamp.
    if target.file_name().is_some_and(|n| n == "agents-config.yaml") {
        crate::agents::invalidate_config_cache();
    }
    Ok(())
}

/// s827 (C8) - persist a clipboard image and return its ABSOLUTE path: a PTY cannot carry the bytes,
/// so Claude Code gets the path (the channel drag-and-drop already uses).
///
/// The extension comes from the MIME type by allowlist, never from caller text: the name is the one
/// part of a disk write an attacker controls.
pub(crate) fn image_extension(mime: &str) -> &'static str {
    match mime.trim().to_ascii_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        _ => "png",
    }
}

/// s829: `async` + `spawn_blocking` - a pasted screenshot is megabytes, and a sync command writes on
/// the main thread (the s691 freeze class, `tests/command_threading.rs`). The disk work stays pure below.
#[tauri::command]
pub(crate) async fn save_clipboard_image(bytes: Vec<u8>, mime: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || write_clipboard_image(bytes, mime))
        .await
        .map_err(|e| format!("save_clipboard_image task: {e}"))?
}

pub(crate) fn write_clipboard_image(bytes: Vec<u8>, mime: String) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("clipboard image was empty".into());
    }
    let dir = std::env::temp_dir().join("claude-launcher-images");
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {dir:?}: {e}"))?;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| format!("clock: {e}"))?
        .as_millis();
    let target = dir.join(format!("clipboard-{ts}.{}", image_extension(&mime)));
    std::fs::write(&target, bytes).map_err(|e| format!("write {target:?}: {e}"))?;
    Ok(target.to_string_lossy().into_owned())
}

/// s839 - the ABSOLUTE paths of the files on a macOS pasteboard.
///
/// A webview `File` has a name but no path in WKWebView, so paste/drop alone yields bare basenames
/// Claude Code cannot open; the pasteboard holds the real file URLs.
///
/// MEASURED (macOS 25.5): a Finder Cmd+C puts `public.file-url` + `NSFilenamesPboardType` on the
/// general pasteboard; a drag in flight puts the same on the named drag pasteboard (readable cross-process).
///
/// Via `osascript -l JavaScript`, not a new objc dependency (~90 ms, only when files are involved).
/// Non-macOS returns an empty list. `board`: `"drag"` for a drop in progress, else the general one.
#[tauri::command]
pub(crate) async fn clipboard_file_paths(board: Option<String>) -> Result<Vec<String>, String> {
    let drag = board.as_deref() == Some("drag");
    let read = tauri::async_runtime::spawn_blocking(move || read_pasteboard_file_paths(drag))
        .await
        .map_err(|e| format!("clipboard_file_paths task: {e}"))?;
    // B161: the composer's warning lives in the webview console only; the app log keeps the answer.
    match &read {
        Ok(paths) => log::info!("clipboard_file_paths (drag={drag}): {} path(s)", paths.len()),
        Err(e) => log::warn!("clipboard_file_paths (drag={drag}) failed: {e}"),
    }
    read
}

/// The JXA program, kept as a constant so it is reviewable next to the doc comment above.
#[cfg(target_os = "macos")]
const PASTEBOARD_READER_JS: &str = r#"
ObjC.import('AppKit');
var args = ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments);
var named = args.filter(function (a) { return a.indexOf('board=') === 0; }).map(function (a) { return a.slice(6); })[0];
var pb = named ? $.NSPasteboard.pasteboardWithName($(named))
       : args.indexOf('drag') >= 0 ? $.NSPasteboard.pasteboardWithName($.NSPasteboardNameDrag)
       : $.NSPasteboard.generalPasteboard;
var opts = $.NSDictionary.dictionaryWithObjectForKey(
  $.NSNumber.numberWithBool(true), $.NSPasteboardURLReadingFileURLsOnlyKey);
var objs = pb.readObjectsForClassesOptions($([$.NSURL]), opts);
var out = [];
if (objs && objs.count) {
  for (var i = 0; i < objs.count; i++) out.push(ObjC.unwrap(objs.objectAtIndex(i).path));
}
// B161: the script's VALUE goes to stdout; JXA's console.log goes to stderr, so the paths the
// reader logged were never seen and every Finder paste reported "no file path".
JSON.stringify(out);
"#;

#[cfg(target_os = "macos")]
pub(crate) fn read_pasteboard_file_paths(drag: bool) -> Result<Vec<String>, String> {
    read_pasteboard_paths_with(if drag { "drag" } else { "general" })
}

/// `board_arg`: `drag`, `general`, or `board=<name>` (a private pasteboard, for the test). B161: no
/// leading dashes - osascript rejects `--drag` as an illegal option, so the drag read always failed.
#[cfg(target_os = "macos")]
fn read_pasteboard_paths_with(board_arg: &str) -> Result<Vec<String>, String> {
    let mut cmd = std::process::Command::new("osascript");
    cmd.args(["-l", "JavaScript", "-e", PASTEBOARD_READER_JS, board_arg]);
    let out = cmd.output().map_err(|e| format!("osascript (pasteboard): {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "osascript (pasteboard) exited {}: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    parse_pasteboard_paths(&String::from_utf8_lossy(&out.stdout))
}

/// T1874: an Explorer copy carries no `text/plain`; the files sit on the clipboard as `CF_HDROP`
/// (the list a drop carries). A drop in flight has no named pasteboard on Windows (`drag` = empty).
#[cfg(windows)]
pub(crate) fn read_pasteboard_file_paths(drag: bool) -> Result<Vec<String>, String> {
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    };
    if drag {
        return Ok(Vec::new());
    }
    // SAFETY: plain Win32 clipboard calls; the handle is only read between Open and Close.
    unsafe {
        if IsClipboardFormatAvailable(CF_HDROP) == 0 {
            return Ok(Vec::new());
        }
        // Another program may hold the clipboard briefly (a clipboard manager): a few short retries,
        // then a visible error rather than an empty answer.
        let mut opened = false;
        for _ in 0..10 {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        if !opened {
            return Err("the clipboard is held by another program".into());
        }
        let handle = GetClipboardData(CF_HDROP);
        let paths = if handle.is_null() {
            Vec::new()
        } else {
            hdrop_paths(handle)
        };
        CloseClipboard();
        Ok(paths)
    }
}

/// The standard clipboard format of a file list (`CF_HDROP`, winuser.h).
#[cfg(windows)]
const CF_HDROP: u32 = 15;

/// Every path in an `HDROP` (a `DROPFILES` block), in order.
///
/// # Safety
/// `hdrop` must be a valid `HDROP` for the duration of the call.
#[cfg(windows)]
unsafe fn hdrop_paths(hdrop: windows_sys::Win32::Foundation::HANDLE) -> Vec<String> {
    use windows_sys::Win32::UI::Shell::DragQueryFileW;
    let count = DragQueryFileW(hdrop, u32::MAX, std::ptr::null_mut(), 0);
    let mut out = Vec::with_capacity(count as usize);
    for i in 0..count {
        let len = DragQueryFileW(hdrop, i, std::ptr::null_mut(), 0);
        if len == 0 {
            continue;
        }
        let mut buf = vec![0u16; len as usize + 1];
        let got = DragQueryFileW(hdrop, i, buf.as_mut_ptr(), buf.len() as u32);
        out.push(String::from_utf16_lossy(&buf[..got as usize]));
    }
    out
}

#[cfg(not(any(target_os = "macos", windows)))]
pub(crate) fn read_pasteboard_file_paths(_drag: bool) -> Result<Vec<String>, String> {
    Ok(Vec::new())
}

/// The reader prints ONE JSON array on stdout (JXA's `console.log` goes to stderr on some macOS
/// builds, so the last non-empty line is taken). T1822: compiled on macOS and in tests only (T1785).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_pasteboard_paths(stdout: &str) -> Result<Vec<String>, String> {
    let line = stdout
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("[]");
    let parsed: Vec<String> = serde_json::from_str(line.trim())
        .map_err(|e| format!("pasteboard reader emitted non-JSON ({e}): {line}"))?;
    // A non-absolute path is not a file the session can open. s847 T1785: absolute by the
    // PASTEBOARD's rule, not `Path::is_absolute` (which answers for the compile host and dropped every
    // POSIX path on Windows).
    Ok(parsed.into_iter().filter(|p| is_absolute_file_path(p)).collect())
}

/// Absolute as the pasteboard means it: POSIX root (`/…`), Windows drive (`C:\…`, `C:/…`) or UNC
/// (`\\host\share`) - decided by the STRING, so the answer is the same on every build OS.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn is_absolute_file_path(p: &str) -> bool {
    if p.starts_with('/') || p.starts_with("\\\\") {
        return true;
    }
    let b = p.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
}

/// T1746 item 15: which root a preview path resolved against; the drawer prints it so a file from
/// the "wrong" tree is visible as such.
pub(crate) const ROOT_ABSOLUTE: &str = "absolute path";
pub(crate) const ROOT_SESSION_CWD: &str = "session cwd";
pub(crate) const ROOT_AGENT: &str = "agent root";
pub(crate) const ROOT_REPO: &str = "repo root";
pub(crate) const ROOT_PROCESS_CWD: &str = "launcher cwd";

/// T569 #3 / T1746 item 15: ordered resolution candidates for a previewed path, each labelled with
/// its root. Absolute paths pass through (read-only preview; referenced files often live outside the root).
///
/// The session's `cwd` goes FIRST: a relative path written by an agent in a worktree means that
/// directory, not the registry dir or the repo root (s832).
pub(crate) fn resolve_preview_candidates_labeled(
    path: &str,
    session_cwd: Option<&std::path::Path>,
    agent_root: Option<&std::path::Path>,
) -> Vec<(PathBuf, &'static str)> {
    // B273: a UNC / device path is never stat'ed (an SMB probe leaks the NTLM hash).
    if crate::path::is_remote_path(path) {
        return Vec::new();
    }
    let raw = PathBuf::from(path);
    if raw.is_absolute() {
        return vec![(raw, ROOT_ABSOLUTE)];
    }
    // B365: Claude Code's screen abbreviates the home folder (`~\work\shot.png`), and the streaming
    // reply's picture is read from that spelling.
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        // Review 2026-10-27: `~\\host\share` would join to a network path and get stat'ed - the
        // B273 leak. The rest must be a plain relative path under home.
        let rel = std::path::Path::new(rest);
        if rel.has_root()
            || rel.is_absolute()
            || rest.starts_with(['/', '\\'])
            || crate::path::is_remote_path(rest)
        {
            return Vec::new();
        }
        if let Some(home) = dirs::home_dir() {
            let joined = home.join(rest);
            if crate::path::is_remote_path(&joined.to_string_lossy()) {
                return Vec::new();
            }
            return vec![(joined, ROOT_ABSOLUTE)];
        }
    }
    let mut candidates: Vec<(PathBuf, &'static str)> = Vec::new();
    let push = |p: PathBuf, label: &'static str, out: &mut Vec<(PathBuf, &'static str)>| {
        if !out.iter().any(|(existing, _)| existing == &p) {
            out.push((p, label));
        }
    };
    if let Some(cwd) = session_cwd {
        push(cwd.join(path), ROOT_SESSION_CWD, &mut candidates);
    }
    if let Some(ar) = agent_root {
        push(ar.join(path), ROOT_AGENT, &mut candidates);
    }
    // repo-root (robust detection via env / the projects-root setting / exe-walk / cwd-walk).
    push(resolve_working_dir(path), ROOT_REPO, &mut candidates);
    if let Ok(cwd) = std::env::current_dir() {
        push(cwd.join(path), ROOT_PROCESS_CWD, &mut candidates);
    }
    candidates
}

/// Path-only view of the list above, for older ordering tests; production needs the root label.
#[cfg(test)]
pub(crate) fn resolve_preview_candidates(path: &str, agent_root: Option<&std::path::Path>) -> Vec<PathBuf> {
    resolve_preview_candidates_labeled(path, None, agent_root)
        .into_iter()
        .map(|(p, _)| p)
        .collect()
}

/// The answer a preview read gives back: the bytes AND which root they came from (T1746 item 15).
#[derive(Debug, Serialize)]
pub struct FilePreview {
    pub contents: String,
    /// The file actually read, absolute.
    pub path: String,
    /// One of the `ROOT_*` labels.
    pub root: String,
    /// B36: set when the file is not UTF-8 text. `contents` is then empty and the drawer never
    /// offers the text editor.
    pub binary: Option<BinaryInfo>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct BinaryInfo {
    pub size: u64,
    /// From the extension allowlist in `binary_mime_for_path`; `None` = unknown type.
    pub mime: Option<String>,
}

/// Text files above this are refused; binary files are only described, so no cap applies to them.
const TEXT_PREVIEW_CAP: u64 = 2 * 1024 * 1024;

/// B36: extension -> MIME for the binary files the drawer names or previews. Display only.
pub(crate) fn binary_mime_for_path(path: &str) -> Option<&'static str> {
    if let Some(m) = image_mime_for_path(path) {
        return Some(m);
    }
    let lower = path.to_ascii_lowercase();
    match lower.rsplit('.').next().unwrap_or("") {
        "pdf" => Some("application/pdf"),
        "zip" => Some("application/zip"),
        "gz" | "tgz" => Some("application/gzip"),
        "7z" => Some("application/x-7z-compressed"),
        "tar" => Some("application/x-tar"),
        "exe" | "dll" => Some("application/vnd.microsoft.portable-executable"),
        "docx" => Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "xlsx" => Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "pptx" => Some("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "mp3" => Some("audio/mpeg"),
        "mp4" | "m4v" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "ico" => Some("image/x-icon"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

/// Is this head of a file binary? A NUL byte, or bytes that are not UTF-8 - except a multi-byte
/// character cut by the end of the sample.
fn head_is_binary(head: &[u8]) -> bool {
    if head.contains(&0) {
        return true;
    }
    match std::str::from_utf8(head) {
        Ok(_) => false,
        Err(e) => e.error_len().is_some(),
    }
}

/// B36: read one resolved candidate for the drawer. A binary file (by its first 8 KB, or by a
/// UTF-8 failure further in) comes back typed as `binary`, never as a Rust error string.
pub(crate) fn preview_candidate(cand: &Path, label: &str) -> Result<FilePreview, String> {
    use std::io::Read;
    let metadata = std::fs::metadata(cand).map_err(|e| format!("metadata {cand:?}: {e}"))?;
    let size = metadata.len();
    let binary = || FilePreview {
        contents: String::new(),
        path: cand.to_string_lossy().into_owned(),
        root: label.to_string(),
        binary: Some(BinaryInfo {
            size,
            mime: binary_mime_for_path(&cand.to_string_lossy()).map(str::to_string),
        }),
    };
    let mut head = Vec::with_capacity(8192);
    std::fs::File::open(cand)
        .and_then(|f| f.take(8192).read_to_end(&mut head))
        .map_err(|e| format!("read {cand:?}: {e}"))?;
    if head_is_binary(&head) {
        return Ok(binary());
    }
    if size > TEXT_PREVIEW_CAP {
        return Err(format!("file too large ({size} B > 2 MB): {}", cand.display()));
    }
    let bytes = std::fs::read(cand).map_err(|e| format!("read {cand:?}: {e}"))?;
    match String::from_utf8(bytes) {
        Ok(contents) => Ok(FilePreview {
            contents,
            path: cand.to_string_lossy().into_owned(),
            root: label.to_string(),
            binary: None,
        }),
        Err(_) => Ok(binary()),
    }
}

/// Rendered when nothing matched — prefixed so the frontend can branch on the CLASS, never prose.
pub(crate) const PREVIEW_NOT_FOUND: &str = "FILE_NOT_FOUND:";

/// s842 obs 26 - several project files carry this basename; prefixed like the miss above so the
/// drawer can offer a picker.
pub(crate) const PREVIEW_AMBIGUOUS: &str = "FILE_AMBIGUOUS:";

/// Which root label a basename search answered from.
pub(crate) const ROOT_PROJECT_SEARCH: &str = "project file search";

// ---------------------------------------------------------------------------
// s842 obs 26 - a BARE file name in pane text. Every candidate joins the name onto a root, so a
// bare name only ever resolved at a root's top level; the project's own file list settles it.
// ---------------------------------------------------------------------------

/// Is this a bare basename — a name with no directory part at all? Only those go to the search;
/// anything carrying a separator already means a location and must not be second-guessed.
pub(crate) fn is_bare_basename(path: &str) -> bool {
    let p = path.trim();
    !p.is_empty()
        && !p.contains('/')
        && !p.contains('\\')
        && p != "."
        && p != ".."
        && Path::new(p).file_name().map(|f| f == p).unwrap_or(false)
}

/// `name.ext:123` → (`name.ext`, Some(123)). A colon that is not a trailing line number is left
/// alone, because a file name may legally contain one.
pub(crate) fn split_line_suffix(path: &str) -> (&str, Option<u32>) {
    match path.rsplit_once(':') {
        Some((head, tail))
            if !head.is_empty() && !tail.is_empty() && tail.chars().all(|c| c.is_ascii_digit()) =>
        {
            (head, tail.parse().ok())
        }
        _ => (path, None),
    }
}

/// Directories a bounded walk never descends into — build output and VCS internals hold thousands
/// of files and none of them is what an agent meant by a bare name.
const SEARCH_SKIP_DIRS: [&str; 8] = [
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".venv",
    "__pycache__",
    ".next",
];

/// How deep the fallback walk goes, and how many hits it collects before it stops. Both exist so a
/// click can never turn into a full-disk scan.
const SEARCH_MAX_DEPTH: usize = 8;
const SEARCH_MAX_HITS: usize = 25;

/// Every file in `root` whose basename is `name`, relative-path order, capped.
///
/// `git ls-files` first (respects `.gitignore`, milliseconds); a non-git root or a failing git
/// falls back to a bounded walk - never to nothing, which would read as "no such file".
pub(crate) fn find_by_basename(root: &Path, name: &str) -> Vec<PathBuf> {
    if let Some(hits) = git_ls_files_matching(root, name) {
        return hits;
    }
    walk_for_basename(root, name)
}

fn git_ls_files_matching(root: &Path, name: &str) -> Option<Vec<PathBuf>> {
    let out = crate::git_command()
        .arg("-C")
        .arg(root)
        .args(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let mut hits: Vec<PathBuf> = Vec::new();
    for rel in String::from_utf8_lossy(&out.stdout).split('\0') {
        if rel.is_empty() {
            continue;
        }
        if Path::new(rel).file_name().map(|f| f == name).unwrap_or(false) {
            hits.push(root.join(rel));
            if hits.len() >= SEARCH_MAX_HITS {
                break;
            }
        }
    }
    Some(hits)
}

fn walk_for_basename(root: &Path, name: &str) -> Vec<PathBuf> {
    let mut hits: Vec<PathBuf> = Vec::new();
    let mut queue: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    while let Some((dir, depth)) = queue.pop() {
        if hits.len() >= SEARCH_MAX_HITS || depth > SEARCH_MAX_DEPTH {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(ft) = entry.file_type() else { continue };
            let file_name = entry.file_name();
            let file_name = file_name.to_string_lossy();
            if ft.is_dir() {
                if SEARCH_SKIP_DIRS.contains(&file_name.as_ref()) {
                    continue;
                }
                queue.push((path, depth + 1));
            } else if file_name == name {
                hits.push(path);
                if hits.len() >= SEARCH_MAX_HITS {
                    break;
                }
            }
        }
    }
    hits.sort();
    hits
}

/// The roots a bare name is searched in, nearest-first and de-duplicated.
pub(crate) fn basename_search_roots(session_cwd: Option<&Path>, agent_root: Option<&Path>) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    for cand in [session_cwd, agent_root].into_iter().flatten() {
        if cand.is_dir() && !roots.iter().any(|r| r == cand) {
            roots.push(cand.to_path_buf());
        }
    }
    roots
}

/// The message for a bare name several files answer to. The drawer turns it into a picker; the
/// paths are absolute so a pick needs no further resolution.
pub(crate) fn ambiguous_message(name: &str, hits: &[PathBuf]) -> String {
    let list = hits
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join("\n  - ");
    format!(
        "{PREVIEW_AMBIGUOUS} {name}\n{} files in the project carry this name:\n  - {list}",
        hits.len()
    )
}

fn agent_root_for(agent_id: Option<&str>, app: &tauri::AppHandle) -> Option<PathBuf> {
    agent_id.and_then(|aid| {
        load_agents_config(app).ok().and_then(|agents| {
            agents
                .iter()
                .find(|a| a.id == aid)
                .map(|a| resolve_working_dir(&a.working_dir))
        })
    })
}

/// Message for a path that matched no candidate root. Pure, so the "which roots were tried" list
/// is testable without a filesystem.
pub(crate) fn not_found_message(path: &str, candidates: &[(PathBuf, &'static str)]) -> String {
    let tried = candidates
        .iter()
        .map(|(p, label)| format!("{} ({label})", p.display()))
        .collect::<Vec<_>>()
        .join("\n  - ");
    format!("{PREVIEW_NOT_FOUND} {path}\nTried:\n  - {tried}")
}

/// T569 #3: read a file for PREVIEW with multi-root resolution (absolute paths and files outside
/// the agent's project). Read-only; does NOT enforce the `read_file` sandbox.
///
/// `cwd` (T1746 item 15) is the SESSION's working directory; it wins over the registry's dir.
/// B407: async + `spawn_blocking` (it probes several roots, may search a project by basename and reads the file: the threading gate).
#[tauri::command]
pub(crate) async fn read_file_preview(
    path: String,
    agent_id: Option<String>,
    cwd: Option<String>,
    app: tauri::AppHandle,
) -> Result<FilePreview, String> {
    tauri::async_runtime::spawn_blocking(move || read_file_preview_blocking(path, agent_id, cwd, app))
        .await
        .map_err(|e| format!("read_file_preview: task join failed: {e}"))?
}

fn read_file_preview_blocking(
    path: String,
    agent_id: Option<String>,
    cwd: Option<String>,
    app: tauri::AppHandle,
) -> Result<FilePreview, String> {
    crate::path::refuse_remote_path(&path)?;
    let agent_root = agent_root_for(agent_id.as_deref(), &app);
    let session_cwd = cwd.filter(|c| !c.trim().is_empty()).map(PathBuf::from);
    // s842 obs 26: `core.md:12` is a file plus a line number, not a file called "core.md:12".
    let (path, _line) = {
        let (head, line) = split_line_suffix(&path);
        (head.to_string(), line)
    };
    let candidates = resolve_preview_candidates_labeled(&path, session_cwd.as_deref(), agent_root.as_deref());

    for (cand, label) in &candidates {
        if cand.is_file() {
            return preview_candidate(cand, label);
        }
    }

    // s842 obs 26: a BARE name means the one project file called that; see `find_by_basename`.
    if is_bare_basename(&path) {
        let roots = basename_search_roots(session_cwd.as_deref(), agent_root.as_deref());
        for root in &roots {
            let hits = find_by_basename(root, &path);
            match hits.len() {
                0 => continue,
                1 => {
                    return preview_candidate(&hits[0], ROOT_PROJECT_SEARCH);
                }
                _ => return Err(ambiguous_message(&path, &hits)),
            }
        }
    }

    Err(not_found_message(&path, &candidates))
}

// ---------------------------------------------------------------------------
// s837 point 6 - "Deleted" has to be a MEASUREMENT. CC's `bashEditDiff` marks files
// `deleted: true` that a command removed and rewrote; the launcher asks the disk instead.

/// Does this path exist NOW? Relative paths resolve against `cwd` when one is given.
pub(crate) fn path_exists_at(path: &str, cwd: Option<&str>) -> bool {
    if crate::path::is_remote_path(path) {
        return false;
    }
    let p = Path::new(path);
    if p.is_absolute() {
        return p.exists();
    }
    match cwd {
        Some(dir) if !dir.trim().is_empty() => Path::new(dir).join(p).exists(),
        _ => p.exists(),
    }
}

/// B18: a path becomes a link only if this says it exists. Same candidates and order as
/// `read_file_preview`, so "is a link" and "opens" cannot disagree.
#[tauri::command]
pub(crate) async fn preview_path_exists(
    path: String,
    agent_id: Option<String>,
    cwd: Option<String>,
    folder: Option<bool>,
    app: tauri::AppHandle,
) -> bool {
    let agent_root = agent_root_for(agent_id.as_deref(), &app);
    tauri::async_runtime::spawn_blocking(move || {
        let session_cwd = cwd.filter(|c| !c.trim().is_empty()).map(PathBuf::from);
        let (head, _line) = split_line_suffix(&path);
        let want_dir = folder.unwrap_or(false);
        resolve_preview_candidates_labeled(head, session_cwd.as_deref(), agent_root.as_deref())
            .iter()
            .any(|(cand, _)| if want_dir { cand.is_dir() } else { cand.is_file() })
    })
    .await
    .unwrap_or(false)
}

/// B46: open a folder path from a message in the system file manager, resolved with the preview's
/// candidates so a relative folder opens from its session.
#[tauri::command]
pub(crate) async fn open_folder_in_os(
    path: String,
    agent_id: Option<String>,
    cwd: Option<String>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::path::refuse_remote_path(path.trim())?;
    let agent_root = agent_root_for(agent_id.as_deref(), &app);
    tauri::async_runtime::spawn_blocking(move || {
        let session_cwd = cwd.filter(|c| !c.trim().is_empty()).map(PathBuf::from);
        let dir =
            resolve_preview_candidates_labeled(path.trim(), session_cwd.as_deref(), agent_root.as_deref())
                .into_iter()
                .map(|(cand, _)| cand)
                .find(|cand| cand.is_dir())
                .ok_or_else(|| format!("The folder was not found: {path}"))?;
        crate::open_default::open_dir_with_os(&dir)
    })
    .await
    .map_err(|e| format!("open_folder_in_os: {e}"))?
}

/// Async by default (the `command_threading` gate): a stat can block on a stalled network mount,
/// and this runs per changed file of a turn.
#[tauri::command]
pub(crate) async fn path_exists(path: String, cwd: Option<String>) -> bool {
    tauri::async_runtime::spawn_blocking(move || path_exists_at(&path, cwd.as_deref()))
        .await
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// T1746 item 9 - images. `read_file_preview` returns a `String`; this carries the bytes across IPC.
// ---------------------------------------------------------------------------

/// Biggest image the launcher will inline. Base64 is ~4/3 of the bytes and crosses IPC as one JSON
/// string; screenshots measured 40-420 kB.
pub(crate) const IMAGE_BYTE_CAP: u64 = 8 * 1024 * 1024;

/// B36: PDFs run larger; above this the drawer describes the file and offers "Open in default app".
pub(crate) const PDF_BYTE_CAP: u64 = 20 * 1024 * 1024;

/// B60: a video plays in the drawer from the same byte seam; above this the drawer describes the
/// file (a long video would need streaming).
pub(crate) const VIDEO_BYTE_CAP: u64 = 40 * 1024 * 1024;

/// B60: the video types the webview plays (WebView2: H.264/AAC in MP4, VP8/VP9 in WebM).
pub(crate) fn video_mime_for_path(path: &str) -> Option<&'static str> {
    match path.to_ascii_lowercase().rsplit('.').next().unwrap_or("") {
        "mp4" | "m4v" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        _ => None,
    }
}

/// Prefix for "this is an image the launcher will not decode" — branch on the class, not the prose.
pub(crate) const IMAGE_UNSUPPORTED: &str = "IMAGE_UNSUPPORTED:";

#[derive(Debug, Serialize)]
pub struct ImagePayload {
    /// MIME type derived from the EXTENSION allowlist below, never from the file's own bytes.
    pub mime: String,
    /// Standard base64, no data-URL prefix (the frontend builds the URL).
    pub data: String,
    pub path: String,
    pub root: String,
}

/// Extension -> MIME, allowlist only. An unlisted extension is `None`: the launcher says it cannot
/// render the file rather than handing the webview bytes it guessed the type of.
pub(crate) fn image_mime_for_path(path: &str) -> Option<&'static str> {
    let lower = path.to_ascii_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or("");
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// Read an image file and hand it back as base64 + its MIME type. Async + `spawn_blocking`
/// (the s691 freeze class, `command_threading` gate).
#[tauri::command]
pub(crate) async fn read_file_base64(
    path: String,
    agent_id: Option<String>,
    cwd: Option<String>,
    app: tauri::AppHandle,
) -> Result<ImagePayload, String> {
    crate::path::refuse_remote_path(&path)?;
    let agent_root = agent_root_for(agent_id.as_deref(), &app);
    let session_cwd = cwd.filter(|c| !c.trim().is_empty()).map(PathBuf::from);
    let candidates = resolve_preview_candidates_labeled(&path, session_cwd.as_deref(), agent_root.as_deref());
    tauri::async_runtime::spawn_blocking(move || read_image_candidates(&path, &candidates))
        .await
        .map_err(|e| format!("read_file_base64 task: {e}"))?
}

/// The disk half, pure enough to unit-test: first existing candidate wins, the extension decides
/// the MIME, the cap is enforced before the bytes are read.
pub(crate) fn read_image_candidates(
    path: &str,
    candidates: &[(PathBuf, &'static str)],
) -> Result<ImagePayload, String> {
    for (cand, label) in candidates {
        if !cand.is_file() {
            continue;
        }
        let name = cand.to_string_lossy();
        // B36: a PDF rides the same seam; the drawer shows it in the webview's own PDF viewer.
        let (mime, cap) = match image_mime_for_path(&name) {
            Some(m) => (m, IMAGE_BYTE_CAP),
            None if binary_mime_for_path(&name) == Some("application/pdf") => {
                ("application/pdf", PDF_BYTE_CAP)
            }
            None if video_mime_for_path(&name).is_some() => {
                (video_mime_for_path(&name).unwrap_or_default(), VIDEO_BYTE_CAP)
            }
            None => return Err(format!("{IMAGE_UNSUPPORTED} {}", cand.display())),
        };
        let metadata = std::fs::metadata(cand).map_err(|e| format!("metadata {cand:?}: {e}"))?;
        if metadata.len() > cap {
            return Err(format!(
                "file too large to preview ({} B > {} B): {}",
                metadata.len(),
                cap,
                cand.display()
            ));
        }
        let bytes = std::fs::read(cand).map_err(|e| format!("read {cand:?}: {e}"))?;
        return Ok(ImagePayload {
            mime: mime.to_string(),
            data: base64_encode(&bytes),
            path: cand.to_string_lossy().into_owned(),
            root: (*label).to_string(),
        });
    }
    Err(not_found_message(path, candidates))
}

/// Standard base64 (RFC 4648), no line breaks. Hand-written: the crate has no base64 dependency.
pub(crate) fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            ALPHABET[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHABET[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

// ---------------------------------------------------------------------------
// B6 - the live tail of a background command's output file, polled every ~2 s by the pane's popover.
// `read_file_preview` reads the WHOLE file synchronously, so it does not fit a poll.
// ---------------------------------------------------------------------------

/// Largest window `read_file_tail` returns, whatever the caller asks for.
pub(crate) const TAIL_BYTE_CAP: u64 = 256 * 1024;

#[derive(Debug, Serialize)]
pub struct FileTail {
    /// The last bytes of the file as text (lossy UTF-8), starting at a line boundary when cut.
    pub text: String,
    /// The file's size when read.
    pub size: u64,
    /// true when the file is longer than the window (the head was not read).
    pub truncated: bool,
}

/// The disk half: the last `max_bytes` (capped at [`TAIL_BYTE_CAP`]) of an ABSOLUTE path. A cut
/// window drops its first, partial line.
pub(crate) fn read_tail_at(path: &Path, max_bytes: u64) -> Result<FileTail, String> {
    use std::io::{Read, Seek, SeekFrom};
    if !path.is_absolute() {
        return Err(format!("not an absolute path: {}", path.display()));
    }
    let mut file = std::fs::File::open(path).map_err(|e| format!("open {path:?}: {e}"))?;
    let meta = file.metadata().map_err(|e| format!("stat {path:?}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("not a file: {}", path.display()));
    }
    let size = meta.len();
    let window = max_bytes.clamp(1, TAIL_BYTE_CAP).min(size);
    let start = size - window;
    if start > 0 {
        file.seek(SeekFrom::Start(start))
            .map_err(|e| format!("seek {path:?}: {e}"))?;
    }
    let mut buf = Vec::with_capacity(window as usize);
    file.take(window)
        .read_to_end(&mut buf)
        .map_err(|e| format!("read {path:?}: {e}"))?;
    let mut text = String::from_utf8_lossy(&buf).into_owned();
    if start > 0 {
        if let Some(i) = text.find('\n') {
            text = text[i + 1..].to_string();
        }
    }
    Ok(FileTail {
        text,
        size,
        truncated: start > 0,
    })
}

/// Async + `spawn_blocking` (the `command_threading` gate): polled while a popover is open, and the
/// file can sit on a slow disk.
#[tauri::command]
pub(crate) async fn read_file_tail(path: String, max_bytes: Option<u64>) -> Result<FileTail, String> {
    crate::path::refuse_remote_path(&path)?;
    let max = max_bytes.unwrap_or(64 * 1024);
    tauri::async_runtime::spawn_blocking(move || read_tail_at(Path::new(&path), max))
        .await
        .map_err(|e| format!("read_file_tail task: {e}"))?
}

#[cfg(test)]
mod file_tail_tests {
    use super::{read_tail_at, TAIL_BYTE_CAP};

    fn temp_file(name: &str, body: &[u8]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("lc-tail-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("task.output");
        std::fs::write(&f, body).unwrap();
        f
    }

    #[test]
    fn a_short_file_comes_back_whole() {
        let f = temp_file("short", b"one\ntwo\n");
        let t = read_tail_at(&f, 1024).unwrap();
        assert_eq!(t.text, "one\ntwo\n");
        assert_eq!(t.size, 8);
        assert!(!t.truncated);
    }

    #[test]
    fn a_long_file_returns_its_tail_from_a_line_boundary() {
        let f = temp_file("long", b"aaaa\nbbbb\ncccc\n");
        // a 7-byte window is "bb\ncccc\n" minus one byte of the head: the partial line is dropped
        let t = read_tail_at(&f, 7).unwrap();
        assert!(t.truncated);
        assert_eq!(t.text, "cccc\n");
        assert_eq!(t.size, 15);
    }

    #[test]
    fn the_window_is_capped() {
        let body = vec![b'x'; (TAIL_BYTE_CAP + 10) as usize];
        let f = temp_file("cap", &body);
        let t = read_tail_at(&f, u64::MAX).unwrap();
        assert!(t.truncated);
        assert_eq!(
            t.text.len() as u64,
            TAIL_BYTE_CAP,
            "no newline in the window: kept whole"
        );
    }

    #[test]
    fn a_missing_file_a_relative_path_and_a_directory_are_errors() {
        let missing = std::env::temp_dir().join("lc-tail-definitely-missing.output");
        assert!(read_tail_at(&missing, 10).is_err());
        assert!(read_tail_at(std::path::Path::new("relative.output"), 10).is_err());
        assert!(read_tail_at(&std::env::temp_dir(), 10).is_err());
    }
}

#[cfg(test)]
mod write_order_tests {
    // B407 review: two saves of one file that finish out of order must leave the NEWER one.
    use super::write_in_order;
    use std::collections::BTreeMap;
    use std::path::PathBuf;
    use std::sync::Mutex;

    #[test]
    fn an_older_save_that_lands_after_a_newer_one_is_dropped() {
        let map = Mutex::new(BTreeMap::new());
        let key = PathBuf::from("/mock/project/settings.json");
        let mut disk: Vec<&str> = Vec::new();
        write_in_order(&map, key.clone(), 2, || {
            disk.push("second");
            Ok(())
        })
        .unwrap();
        write_in_order(&map, key.clone(), 1, || {
            disk.push("first");
            Ok(())
        })
        .unwrap();
        write_in_order(&map, key, 3, || {
            disk.push("third");
            Ok(())
        })
        .unwrap();
        assert_eq!(disk, ["second", "third"]);
    }

    #[test]
    fn another_path_and_a_failed_write_do_not_block_a_save() {
        let map = Mutex::new(BTreeMap::new());
        let a = PathBuf::from("/mock/project/a.txt");
        let b = PathBuf::from("/mock/project/b.txt");
        write_in_order(&map, a.clone(), 5, || Ok(())).unwrap();
        let mut wrote_b = false;
        write_in_order(&map, b.clone(), 4, || {
            wrote_b = true;
            Ok(())
        })
        .unwrap();
        assert!(wrote_b, "a ticket on another path never drops this one");
        assert!(write_in_order(&map, b.clone(), 6, || Err("disk full".into())).is_err());
        let mut retried = false;
        write_in_order(&map, b, 5, || {
            retried = true;
            Ok(())
        })
        .unwrap();
        assert!(retried, "a failed write records no ticket");
    }
}

#[cfg(test)]
mod path_exists_tests {
    use super::path_exists_at;

    // s837 point 6: the predicate behind "Deleted".
    #[test]
    fn a_file_that_exists_and_one_that_does_not() {
        let dir = std::env::temp_dir().join(format!("lc-path-exists-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("recreated.txt");
        std::fs::write(&file, b"1").unwrap();

        assert!(path_exists_at(file.to_str().unwrap(), None));
        assert!(path_exists_at("recreated.txt", dir.to_str()));
        assert!(!path_exists_at("never-written.txt", dir.to_str()));

        std::fs::remove_file(&file).unwrap();
        assert!(!path_exists_at(file.to_str().unwrap(), None));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod preview_root_tests {
    // T1746 items 15 + 9 (s832): a relative link in a WORKTREE session must resolve in the worktree.
    use super::{
        base64_encode, image_mime_for_path, not_found_message, read_image_candidates,
        resolve_preview_candidates_labeled, IMAGE_UNSUPPORTED, PREVIEW_NOT_FOUND, ROOT_ABSOLUTE, ROOT_AGENT,
        ROOT_SESSION_CWD,
    };
    use std::path::{Path, PathBuf};

    #[test]
    fn the_session_cwd_is_tried_before_the_agent_root() {
        let cands = resolve_preview_candidates_labeled(
            "notes/leads.md",
            Some(Path::new("/tmp/worktree")),
            Some(Path::new("/tmp/registry")),
        );
        assert_eq!(cands[0].0, PathBuf::from("/tmp/worktree/notes/leads.md"));
        assert_eq!(cands[0].1, ROOT_SESSION_CWD);
        assert_eq!(cands[1].0, PathBuf::from("/tmp/registry/notes/leads.md"));
        assert_eq!(cands[1].1, ROOT_AGENT);
    }

    /// B365: Claude Code's screen abbreviates the home folder; the streaming reply's picture is read
    /// from that spelling, either slash.
    #[test]
    fn b365_a_home_abbreviated_path_resolves_under_home() {
        let home = dirs::home_dir().expect("a home folder");
        for p in ["~/work/shots/a.png", "~\\work\\shots\\a.png"] {
            let cands = resolve_preview_candidates_labeled(p, Some(Path::new("/tmp/worktree")), None);
            assert_eq!(cands.len(), 1, "{p}");
            assert_eq!(cands[0].1, ROOT_ABSOLUTE);
            assert!(cands[0].0.starts_with(&home), "{p}");
            assert!(cands[0].0.ends_with("a.png"), "{p}");
        }
        // a bare `~name` folder is a relative name, not home
        let cands =
            resolve_preview_candidates_labeled("~notes/a.png", Some(Path::new("/tmp/worktree")), None);
        assert_eq!(cands[0].0, PathBuf::from("/tmp/worktree/~notes/a.png"));
        // review 2026-10-27: a network path behind the tilde is never a candidate (the B273 leak)
        for p in [
            "~\\\\host\\share\\a.png",
            "~///host/share/a.png",
            "~//host/share/a.png",
            "~\\\\?\\UNC\\host\\a.png",
        ] {
            assert!(
                resolve_preview_candidates_labeled(p, Some(Path::new("/tmp/worktree")), None).is_empty(),
                "{p}"
            );
        }
    }

    /// B273: a UNC / device path from a reply is never a candidate, so nothing stats it (an SMB
    /// probe leaks the NTLM hash on render); a relative path under a session cwd still resolves.
    #[test]
    fn b273_network_paths_yield_no_candidates() {
        for bad in [
            "\\\\attacker\\s\\a.txt",
            "//attacker/s/a.txt",
            "\\\\?\\UNC\\h\\s\\a",
        ] {
            assert!(
                resolve_preview_candidates_labeled(bad, Some(Path::new("/opt/w")), None).is_empty(),
                "{bad:?}"
            );
            assert!(!super::path_exists_at(bad, Some("/opt/w")), "{bad:?}");
        }
        assert!(!resolve_preview_candidates_labeled("a.txt", Some(Path::new("/opt/w")), None).is_empty());
    }

    /// s847 T1785: on Windows a drive letter, not a leading slash, is absolute; asserting the
    /// Windows shape keeps this case measuring something there.
    #[cfg(windows)]
    const AN_ABSOLUTE_PATH: &str = r"C:\Windows\System32\drivers\etc\hosts";
    #[cfg(not(windows))]
    const AN_ABSOLUTE_PATH: &str = "/etc/hosts";

    #[test]
    fn an_absolute_path_is_its_own_root_and_nothing_else_is_tried() {
        let cands = resolve_preview_candidates_labeled(
            AN_ABSOLUTE_PATH,
            Some(Path::new("/tmp/worktree")),
            Some(Path::new("/tmp/registry")),
        );
        assert_eq!(cands.len(), 1);
        assert_eq!(cands[0].1, ROOT_ABSOLUTE);
    }

    #[test]
    fn without_a_session_cwd_the_old_order_is_unchanged() {
        let cands = resolve_preview_candidates_labeled("a.md", None, Some(Path::new("/tmp/registry")));
        assert_eq!(cands[0].0, PathBuf::from("/tmp/registry/a.md"));
        assert_eq!(cands[0].1, ROOT_AGENT);
    }

    #[test]
    fn the_not_found_message_is_typed_and_names_every_root_it_tried() {
        let msg = not_found_message("x.md", &[(PathBuf::from("/tmp/worktree/x.md"), ROOT_SESSION_CWD)]);
        assert!(msg.starts_with(PREVIEW_NOT_FOUND), "{msg}");
        assert!(msg.contains("/tmp/worktree/x.md (session cwd)"), "{msg}");
    }

    #[test]
    fn the_image_mime_comes_from_an_extension_allowlist_not_from_the_bytes() {
        assert_eq!(image_mime_for_path("/a/b.PNG"), Some("image/png"));
        assert_eq!(image_mime_for_path("/a/b.jpeg"), Some("image/jpeg"));
        assert_eq!(image_mime_for_path("/a/b.webp"), Some("image/webp"));
        assert_eq!(image_mime_for_path("/a/b.svg"), None);
        assert_eq!(image_mime_for_path("/a/b"), None);
    }

    #[test]
    fn base64_matches_the_rfc_vectors_including_both_pad_lengths() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        // A real PNG header — the bytes the webview must get back byte-exact.
        assert_eq!(base64_encode(&[0x89, 0x50, 0x4E, 0x47]), "iVBORw==");
    }

    #[test]
    fn a_real_png_on_disk_comes_back_as_base64_with_its_root_label() {
        let dir = std::env::temp_dir().join(format!("lc-img-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("shot.png");
        std::fs::write(&file, [0x89, 0x50, 0x4E, 0x47]).unwrap();
        let out = read_image_candidates("shot.png", &[(file.clone(), ROOT_SESSION_CWD)]).unwrap();
        assert_eq!(out.mime, "image/png");
        assert_eq!(out.data, "iVBORw==");
        assert_eq!(out.root, ROOT_SESSION_CWD);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_non_image_extension_is_refused_rather_than_guessed() {
        let dir = std::env::temp_dir().join(format!("lc-img-bad-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("notes.md");
        std::fs::write(&file, b"# hello").unwrap();
        let err = read_image_candidates("notes.md", &[(file.clone(), ROOT_SESSION_CWD)]).unwrap_err();
        assert!(err.starts_with(IMAGE_UNSUPPORTED), "{err}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_missing_image_answers_the_typed_not_found_never_an_empty_payload() {
        let err = read_image_candidates(
            "gone.png",
            &[(PathBuf::from("/nonexistent/gone.png"), ROOT_SESSION_CWD)],
        )
        .unwrap_err();
        assert!(err.starts_with(PREVIEW_NOT_FOUND), "{err}");
    }

    /// B36: a linked PDF used to surface `stream did not contain valid UTF-8`.
    #[test]
    fn a_pdf_is_answered_as_typed_binary_not_as_a_utf8_error() {
        let dir = std::env::temp_dir().join(format!("lc-bin-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("doc.pdf");
        let mut bytes = b"%PDF-1.7\n%".to_vec();
        bytes.extend_from_slice(&[0xE2, 0xE3, 0xCF, 0xD3, b'\n']);
        std::fs::write(&file, &bytes).unwrap();
        let out = super::preview_candidate(&file, ROOT_SESSION_CWD).unwrap();
        assert_eq!(out.contents, "");
        assert_eq!(
            out.binary,
            Some(super::BinaryInfo {
                size: bytes.len() as u64,
                mime: Some("application/pdf".into())
            })
        );
        // The same file is served as bytes for the drawer's PDF viewer.
        let payload = read_image_candidates("doc.pdf", &[(file.clone(), ROOT_SESSION_CWD)]).unwrap();
        assert_eq!(payload.mime, "application/pdf");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// B60: an mp4 is described as a typed binary and served as bytes for the drawer's player.
    #[test]
    fn a_video_is_typed_binary_and_served_as_bytes_for_the_player() {
        let dir = std::env::temp_dir().join(format!("lc-vid-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("take.mp4");
        // an ISO BMFF head: size, `ftyp`, brand - and a NUL, as every real mp4 has
        let bytes = [
            0, 0, 0, 0x18, b'f', b't', b'y', b'p', b'i', b's', b'o', b'm', 0, 0, 2, 0,
        ];
        std::fs::write(&file, bytes).unwrap();
        let out = super::preview_candidate(&file, ROOT_SESSION_CWD).unwrap();
        assert_eq!(
            out.binary,
            Some(super::BinaryInfo {
                size: bytes.len() as u64,
                mime: Some("video/mp4".into())
            })
        );
        let payload = read_image_candidates("take.mp4", &[(file.clone(), ROOT_SESSION_CWD)]).unwrap();
        assert_eq!(payload.mime, "video/mp4");
        assert_eq!(super::video_mime_for_path("C:/clips/A.WEBM"), Some("video/webm"));
        assert_eq!(super::video_mime_for_path("song.mp3"), None);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn text_stays_text_and_a_nul_byte_or_an_unknown_blob_is_binary() {
        let dir = std::env::temp_dir().join(format!("lc-bin2-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let text = dir.join("notes.md");
        std::fs::write(&text, "naïve café — über\n").unwrap();
        let out = super::preview_candidate(&text, ROOT_SESSION_CWD).unwrap();
        assert!(out.binary.is_none());
        assert!(out.contents.starts_with("na"));
        let blob = dir.join("data.bin");
        std::fs::write(&blob, [b'a', 0, b'b']).unwrap();
        let out = super::preview_candidate(&blob, ROOT_SESSION_CWD).unwrap();
        assert_eq!(out.binary, Some(super::BinaryInfo { size: 3, mime: None }));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_multibyte_char_cut_by_the_sample_end_is_not_binary() {
        assert!(!super::head_is_binary(&[b'a', 0xC5]));
        assert!(super::head_is_binary(&[b'a', 0xFF, b'b']));
    }
}

#[cfg(test)]
mod clipboard_image_tests {
    // s827 (C8): a module's tests live with the module, not in lib.rs.
    use super::{image_extension, write_clipboard_image};

    #[test]
    fn the_extension_comes_from_the_mime_allowlist_never_from_free_text() {
        assert_eq!(image_extension("image/png"), "png");
        assert_eq!(image_extension("image/jpeg"), "jpg");
        assert_eq!(image_extension("IMAGE/GIF"), "gif");
        assert_eq!(image_extension("image/webp"), "webp");
        // Anything unknown — including an attempt to steer the file name — lands on png.
        assert_eq!(image_extension("image/../../evil.exe"), "png");
        assert_eq!(image_extension(""), "png");
    }

    #[test]
    fn a_pasted_image_lands_on_disk_and_the_path_comes_back() {
        // A 1x1 PNG (the smallest real file this can be asked to keep).
        let png: Vec<u8> = vec![
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        ];
        let path = write_clipboard_image(png.clone(), "image/png".into()).expect("saved");
        assert!(path.ends_with(".png"), "extension in the returned path: {path}");
        let back = std::fs::read(&path).expect("read back");
        assert_eq!(
            back, png,
            "bytes must round-trip — a truncated image is worse than none"
        );
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn an_empty_clipboard_image_is_an_error_not_a_zero_byte_file() {
        assert!(write_clipboard_image(Vec::new(), "image/png".into()).is_err());
    }
}

// Moved from lib.rs's test module (s829): a module's tests belong with the module.
#[cfg(test)]
mod tree_scan_tests {
    use super::*;
    use std::path::Path;

    // T569 #3 - preview path resolution (absolute + multi-root).
    #[test]
    fn preview_candidates_absolute_passes_through() {
        let abs = if cfg!(windows) {
            "C:/Windows/notepad.exe"
        } else {
            "/etc/hosts"
        };
        let c = resolve_preview_candidates(abs, None);
        assert_eq!(c.len(), 1, "absolute path → single direct candidate");
        assert_eq!(c[0], PathBuf::from(abs));
    }

    #[test]
    fn preview_candidates_relative_tries_agent_root_first_then_more() {
        let agent_root = Path::new(if cfg!(windows) {
            "C:/repo/projects/beta"
        } else {
            "/repo/projects/beta"
        });
        let c = resolve_preview_candidates("game_mechanics.md", Some(agent_root));
        // First candidate = agent_root/<path> (in-project files still resolve here).
        assert_eq!(c[0], agent_root.join("game_mechanics.md"));
        // Plus repo-root (+ cwd) fallbacks for files referenced outside the agent root.
        assert!(c.len() >= 2, "relative path → agent-root + repo-root fallbacks");
    }

    #[test]
    fn preview_candidates_relative_without_agent_still_has_repo_fallback() {
        let c = resolve_preview_candidates("results/foo.md", None);
        assert!(
            !c.is_empty(),
            "relative path always has at least a repo-root candidate"
        );
        assert!(c.iter().all(|p| p.is_absolute() || p.components().count() > 0));
    }

    #[test]
    fn scan_tree_rejects_nothing_valid() {
        // Scanning this crate's src dir must yield a TreeNode with children.
        let cwd = std::env::current_dir().unwrap();
        let src = cwd.join("src");
        assert!(src.is_dir(), "expected src/ relative to cargo cwd");
        let node = scan_tree(&src, &cwd, true).expect("scan_tree");
        assert!(node.is_dir);
        assert!(node.has_children);
        let children = node.children.as_ref().expect("children populated");
        assert!(!children.is_empty());
    }

    // s825 F6 - the palette listed NESTED repos' `.git` internals; walkers prune the `.git` /
    // `node_modules` NAMES while `.hidden(false)` keeps dotfiles like `.claude/`.
    #[test]
    fn list_files_prunes_nested_git_but_keeps_dotfiles() {
        let base = std::env::temp_dir().join(format!("s825-f6-{}-{}", std::process::id(), line!()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("a/.git/hooks")).expect("create nested .git");
        std::fs::create_dir_all(base.join("a/src")).expect("create src");
        std::fs::create_dir_all(base.join(".claude")).expect("create .claude");
        std::fs::create_dir_all(base.join("node_modules/pkg")).expect("create node_modules");
        std::fs::write(base.join("a/.git/HEAD"), "ref: refs/heads/main").expect("write HEAD");
        std::fs::write(base.join("a/.git/hooks/pre-commit.sample"), "#!/bin/sh").expect("write hook");
        std::fs::write(base.join("a/src/x.ts"), "export {};").expect("write x.ts");
        std::fs::write(base.join(".claude/settings.json"), "{}").expect("write settings");
        std::fs::write(base.join("node_modules/pkg/index.js"), "0;").expect("write dep");

        let out = list_files_in(&base);

        assert!(
            out.contains(&"a/src/x.ts".to_string()),
            "src file listed: {out:?}"
        );
        assert!(
            out.contains(&".claude/settings.json".to_string()),
            "dotfile dirs stay visible: {out:?}"
        );
        assert!(
            !out.iter().any(|p| p.contains("/.git/")),
            "nested .git internals pruned: {out:?}"
        );
        assert!(
            !out.iter().any(|p| p.starts_with("node_modules/")),
            "node_modules pruned: {out:?}"
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn backslash_normalization_in_scan_tree() {
        // TreeNode.path uses forward slashes so the frontend keys off it on every OS.
        let cwd = std::env::current_dir().unwrap();
        let node = scan_tree(Path::new(&cwd), &cwd, true).expect("scan_tree");
        assert!(!node.path.contains('\\'));
        for child in node.children.as_ref().unwrap_or(&vec![]) {
            assert!(
                !child.path.contains('\\'),
                "child path has backslash: {}",
                child.path
            );
        }
    }

    // Compile-time invariant: the file-list cap protects the UI from loading 100k paths
    // in huge repos, while staying loose enough to cover typical agent roots.
    const _: () = assert!(LIST_FILES_LIMIT >= 1000 && LIST_FILES_LIMIT <= 50_000);

    /// s839 - the REAL stdout of the JXA reader after a Finder copy of two files (spaces, `·`, `&`
    /// in the names), captured verbatim so the test fails if the output contract changes.
    const REAL_PASTEBOARD_STDOUT: &str = concat!(
        r#"["/tmp/scratch/dir with space/Zoë Müller · Agent systems & engineering.html","#,
        r#""/tmp/scratch/plain.md"]"#,
        "\n"
    );

    #[test]
    fn a_real_finder_copy_yields_both_absolute_paths() {
        let paths = parse_pasteboard_paths(REAL_PASTEBOARD_STDOUT).expect("parse");
        assert_eq!(
            paths,
            vec![
                "/tmp/scratch/dir with space/Zoë Müller · Agent systems & engineering.html".to_string(),
                "/tmp/scratch/plain.md".to_string(),
            ]
        );
    }

    /// s847 T1785 — the absoluteness rule belongs to the pasteboard, not to the build host.
    #[test]
    fn absoluteness_is_decided_by_the_string_on_every_os() {
        assert!(is_absolute_file_path("/tmp/real.md"));
        assert!(is_absolute_file_path(r"C:\Work\u\note.md"));
        assert!(is_absolute_file_path("D:/data/note.md"));
        assert!(is_absolute_file_path(r"\\nas\share\note.md"));
        assert!(!is_absolute_file_path("report.html"));
        assert!(!is_absolute_file_path("./report.html"));
        assert!(!is_absolute_file_path("C:"));
        assert!(!is_absolute_file_path(""));
    }

    /// T1874 - an Explorer copy is a `DROPFILES` block (CF_HDROP), laid out here exactly as Explorer
    /// does (20-byte header, wide, double-NUL list); the live clipboard is never touched.
    #[cfg(windows)]
    #[test]
    fn an_explorer_file_copy_yields_every_absolute_path() {
        use windows_sys::Win32::Foundation::GlobalFree;
        use windows_sys::Win32::System::Memory::{GlobalAlloc, GMEM_FIXED, GMEM_ZEROINIT};
        let files = [r"C:\Work\u\dir with space\Zoë · notes.md", r"D:\data\plain.txt"];
        let mut list: Vec<u16> = Vec::new();
        for f in files {
            list.extend(f.encode_utf16());
            list.push(0);
        }
        list.push(0);
        let header = 20usize; // DROPFILES: pFiles u32, pt (2 x i32), fNC i32, fWide i32
        let size = header + list.len() * 2;
        unsafe {
            let mem = GlobalAlloc(GMEM_FIXED | GMEM_ZEROINIT, size) as *mut u8;
            assert!(!mem.is_null());
            (mem as *mut u32).write_unaligned(header as u32);
            (mem.add(16) as *mut i32).write_unaligned(1); // fWide
            std::ptr::copy_nonoverlapping(list.as_ptr() as *const u8, mem.add(header), list.len() * 2);
            let paths = super::hdrop_paths(mem as _);
            GlobalFree(mem as _);
            assert_eq!(paths, files.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        }
    }

    #[test]
    fn an_empty_pasteboard_is_an_empty_list_not_an_error() {
        assert_eq!(
            parse_pasteboard_paths("[]\n").expect("parse"),
            Vec::<String>::new()
        );
    }

    #[test]
    fn a_relative_entry_is_dropped_rather_than_passed_off_as_a_path() {
        // Never hand the composer something that READS like a path and is not one (bare basenames).
        let paths = parse_pasteboard_paths(r#"["report.html","/tmp/real.md"]"#).expect("parse");
        assert_eq!(paths, vec!["/tmp/real.md".to_string()]);
    }

    #[test]
    fn non_json_output_is_an_error_carrying_what_was_printed() {
        let err = parse_pasteboard_paths("execution error: boom").unwrap_err();
        assert!(err.contains("boom"), "error must quote the output: {err}");
    }

    /// B161: four Finder-copied files came back as "no file path". The real reader runs against a
    /// private named pasteboard holding four file URLs.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_reader_returns_every_file_url_on_a_pasteboard() {
        let dir = std::env::temp_dir().join(format!("lc-b161-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let names = ["alpha.pdf", "beta.pdf", "gamma with space.pdf", "delta.pdf"];
        let files: Vec<String> = names
            .iter()
            .map(|n| {
                let p = dir.join(n);
                std::fs::write(&p, "x").expect("write");
                p.to_string_lossy().into_owned()
            })
            .collect();
        let board = format!("lc-b161-test-{}", std::process::id());
        let writer = format!(
            "ObjC.import('AppKit'); var pb = $.NSPasteboard.pasteboardWithName($('{board}')); \
             pb.clearContents; pb.writeObjects($({}.map(function (p) {{ return $.NSURL.fileURLWithPath(p); }}))); 'ok';",
            serde_json::to_string(&files).expect("json")
        );
        let wrote = std::process::Command::new("osascript")
            .args(["-l", "JavaScript", "-e", &writer])
            .output()
            .expect("osascript");
        assert!(
            wrote.status.success(),
            "writer: {}",
            String::from_utf8_lossy(&wrote.stderr)
        );
        let read = super::read_pasteboard_paths_with(&format!("board={board}")).expect("read");
        let canon = |p: &str| std::fs::canonicalize(p).expect("canonicalize");
        assert_eq!(
            read.iter().map(|p| canon(p)).collect::<Vec<_>>(),
            files.iter().map(|p| canon(p)).collect::<Vec<_>>()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

// ---------------------------------------------------------------------------
// s842 obs 26 - a bare file name in pane text resolves through the project's file list.
// ---------------------------------------------------------------------------
#[cfg(test)]
mod basename_resolution_tests {
    use super::*;

    #[test]
    fn a_bare_name_is_recognised_and_a_path_is_not() {
        assert!(is_bare_basename("ops.md"));
        assert!(is_bare_basename("SKILL.md"));
        assert!(!is_bare_basename("preferences/ops.md"));
        assert!(!is_bare_basename("/srv/x/ops.md"));
        assert!(!is_bare_basename("./ops.md"));
        assert!(!is_bare_basename(".."));
        assert!(!is_bare_basename(""));
    }

    #[test]
    fn a_trailing_line_number_is_split_off_and_a_colon_in_a_name_is_not() {
        assert_eq!(split_line_suffix("core.md:12"), ("core.md", Some(12)));
        assert_eq!(split_line_suffix("src/lib.rs:4"), ("src/lib.rs", Some(4)));
        assert_eq!(split_line_suffix("ops.md"), ("ops.md", None));
        assert_eq!(split_line_suffix("weird:name.md"), ("weird:name.md", None));
        assert_eq!(split_line_suffix("core.md:"), ("core.md:", None));
    }

    /// The file is NOT at the root, and a second name is carried by two files: one must resolve,
    /// the other must offer a choice.
    #[test]
    fn a_bare_name_resolves_through_the_project_file_list() {
        let root = std::env::temp_dir().join(format!("cl-basename-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("preferences")).unwrap();
        std::fs::create_dir_all(root.join("skills/alpha")).unwrap();
        std::fs::create_dir_all(root.join("skills/beta")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        std::fs::write(root.join("preferences/ops.md"), "ops").unwrap();
        std::fs::write(root.join("skills/alpha/SKILL.md"), "a").unwrap();
        std::fs::write(root.join("skills/beta/SKILL.md"), "b").unwrap();
        std::fs::write(root.join("node_modules/pkg/ops.md"), "vendored").unwrap();

        // exactly one — and the vendored copy under node_modules is never a candidate
        let hits = find_by_basename(&root, "ops.md");
        assert_eq!(hits.len(), 1, "got {hits:?}");
        assert!(hits[0].ends_with("preferences/ops.md"), "got {hits:?}");

        // ambiguous by design — two skills, both legitimate
        let many = find_by_basename(&root, "SKILL.md");
        assert_eq!(many.len(), 2, "got {many:?}");
        let msg = ambiguous_message("SKILL.md", &many);
        assert!(msg.starts_with(PREVIEW_AMBIGUOUS), "{msg}");
        // s847 T1785: the message names both candidates with enough parent to tell them apart, in
        // the machine's own separator.
        let sep = std::path::MAIN_SEPARATOR;
        assert!(
            msg.contains(&format!("alpha{sep}SKILL.md")) && msg.contains(&format!("beta{sep}SKILL.md")),
            "{msg}"
        );

        // a name nothing carries stays a miss, so the caller's FILE_NOT_FOUND still applies
        assert!(find_by_basename(&root, "nope.md").is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn search_roots_are_nearest_first_and_deduplicated() {
        let dir = std::env::temp_dir();
        let roots = basename_search_roots(Some(&dir), Some(&dir));
        assert_eq!(roots.len(), 1, "the same directory twice is one root: {roots:?}");
        assert!(basename_search_roots(None, None).is_empty());
        assert!(
            basename_search_roots(Some(Path::new("/definitely/not/here")), None).is_empty(),
            "a root that does not exist is not searched"
        );
    }
}
