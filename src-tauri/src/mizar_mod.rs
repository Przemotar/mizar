//! B618 (his pick 2026-11-25, "before 0.2, two places"): Mizar's own Claude Code mod. Its files are
//! built into the binary and written to `<state dir>/mod/` (a fixed folder: a background session's
//! wake keeps the `--plugin-dir` it was started with), every session Mizar starts passes
//! `--plugin-dir <that folder>`, and nothing is written under `~/.claude`. The mod appends what it
//! saw to `<mod>/out/<session id>.jsonl`; this module watches that folder and emits each new line
//! as `mizar-mod` {sessionId, ...line}. The two readers on top: the permission card (the prompt put
//! to the person, with its call) and the turn's end with its reason. The screen stays the fallback:
//! a session without the mod (one started before, or one Mizar only attached to) is read as before.
//! Measured on Windows: docs/research/2026-11-25-b618-mod-probe.md; the Mac: MAC-TEST-PLAN S23.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::Emitter;

/// The mod's files, as shipped: (path under the mod folder, contents).
const FILES: &[(&str, &str)] = &[
    (
        ".claude-plugin/plugin.json",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/mod/.claude-plugin/plugin.json"
        )),
    ),
    (
        "hooks/hooks.json",
        include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/mod/hooks/hooks.json")),
    ),
    (
        "hooks/register.mjs",
        include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/mod/hooks/register.mjs")),
    ),
];

/// The event the UI listens to.
pub(crate) const EVENT: &str = "mizar-mod";

/// `<state dir>/mod`.
pub(crate) fn mod_dir() -> Option<PathBuf> {
    crate::app_identity::state_dir().map(|d| d.join("mod"))
}

/// Writes the shipped files into `dir` where they differ (a new build updates them in place, the
/// folder's path never changes). Returns false when a file could not be written.
pub(crate) fn install_into(dir: &Path) -> bool {
    let mut ok = true;
    for (rel, text) in FILES {
        let path = dir.join(rel);
        if std::fs::read_to_string(&path).ok().as_deref() == Some(*text) {
            continue;
        }
        let written = path
            .parent()
            .map(std::fs::create_dir_all)
            .unwrap_or(Ok(()))
            .and_then(|_| std::fs::write(&path, text));
        if let Err(e) = written {
            log::warn!("mizar mod: cannot write {}: {e}", path.display());
            ok = false;
        }
    }
    let _ = std::fs::create_dir_all(dir.join("out"));
    ok
}

/// The folder a new session's `--plugin-dir` names, the mod written into it first; `None` = no
/// mod for this start (the screen readers carry it, as before).
pub(crate) fn ensure_installed() -> Option<String> {
    let dir = mod_dir()?;
    install_into(&dir).then(|| dir.to_string_lossy().into_owned())
}

/// One line the mod wrote, with the session it came from.
pub(crate) fn event_of(session_id: &str, line: &str) -> Option<serde_json::Value> {
    let mut v: serde_json::Value = serde_json::from_str(line).ok()?;
    let obj = v.as_object_mut()?;
    obj.get("ev")?.as_str()?;
    obj.insert(
        "sessionId".into(),
        serde_json::Value::String(session_id.to_string()),
    );
    Some(v)
}

/// The lines of a log file not seen before. The mod rewrites the whole file and keeps only its
/// newest lines, so "new" is measured by each line's stamp and text, not by a byte offset.
pub(crate) fn new_lines(text: &str, seen: &mut Vec<String>) -> Vec<String> {
    let lines: Vec<String> = text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(String::from)
        .collect();
    let fresh: Vec<String> = lines.iter().filter(|l| !seen.contains(l)).cloned().collect();
    *seen = lines;
    fresh
}

fn session_of(path: &Path) -> Option<String> {
    if path.extension()?.to_str()? != "jsonl" {
        return None;
    }
    Some(path.file_stem()?.to_str()?.to_string())
}

/// Watch `<mod>/out` and emit each new line. A log present at startup counts as seen (its moments
/// are over); a watcher that cannot start is logged once and the screen readers carry the panes.
pub(crate) fn start_watcher(app: tauri::AppHandle) {
    let Some(dir) = mod_dir() else { return };
    install_into(&dir);
    let out = dir.join("out");
    // B696: the per-session logs of sessions a week gone are dropped at start
    crate::file_prune::prune_older_than(&out, crate::file_prune::KEEP_PASTED_FOR);
    let mut seen: HashMap<PathBuf, Vec<String>> = HashMap::new();
    if let Ok(entries) = std::fs::read_dir(&out) {
        for e in entries.flatten() {
            let p = e.path();
            if session_of(&p).is_some() {
                let mut s = Vec::new();
                new_lines(&std::fs::read_to_string(&p).unwrap_or_default(), &mut s);
                seen.insert(p, s);
            }
        }
    }
    // the engine writes the whole file: read it once the writes of this moment settle
    let watched = crate::statusline_feed::watch_folder(
        "mizar-mod",
        &out,
        notify::RecursiveMode::NonRecursive,
        std::time::Duration::from_millis(15),
        |p| session_of(p).is_some(),
        move |changed| {
            for p in changed {
                emit_new(&app, &p, &mut seen);
            }
        },
    );
    if let Err(e) = watched {
        log::warn!("mizar mod: {e}; the screen readers carry the panes");
    }
}

fn emit_new(app: &tauri::AppHandle, path: &Path, seen: &mut HashMap<PathBuf, Vec<String>>) {
    let Some(sid) = session_of(path) else { return };
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    let lines = seen.entry(path.to_path_buf()).or_default();
    for line in new_lines(&text, lines) {
        if let Some(ev) = event_of(&sid, &line) {
            let _ = app.emit(EVENT, &ev);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b618_the_mod_is_written_once_and_updated_in_place() {
        let dir = std::env::temp_dir().join(format!("mizar-mod-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(install_into(&dir));
        for (rel, text) in FILES {
            assert_eq!(std::fs::read_to_string(dir.join(rel)).unwrap(), *text);
        }
        assert!(dir.join("out").is_dir());
        // an older copy is replaced
        std::fs::write(dir.join("hooks/register.mjs"), "old").unwrap();
        assert!(install_into(&dir));
        assert_eq!(
            std::fs::read_to_string(dir.join("hooks/register.mjs")).unwrap(),
            FILES[2].1
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn b618_only_lines_not_seen_before_are_new_when_the_file_is_rewritten() {
        let mut seen = Vec::new();
        assert_eq!(new_lines("a\nb\n", &mut seen), vec!["a", "b"]);
        assert_eq!(new_lines("a\nb\nc\n", &mut seen), vec!["c"]);
        // the mod keeps only its newest lines: an old one dropping off is not news
        assert_eq!(new_lines("b\nc\nd\n", &mut seen), vec!["d"]);
        assert!(new_lines("b\nc\nd\n", &mut seen).is_empty());
    }

    #[test]
    fn b618_a_line_becomes_an_event_of_its_session() {
        let ev = event_of(
            "s-1",
            r#"{"t":1,"ev":"turn.complete","reason":"aborted","agent":null}"#,
        )
        .unwrap();
        assert_eq!(ev["sessionId"], "s-1");
        assert_eq!(ev["reason"], "aborted");
        assert!(event_of("s-1", "not json").is_none());
        assert!(event_of("s-1", r#"{"t":1}"#).is_none());
        assert_eq!(
            session_of(Path::new("/mock/out/abc.jsonl")).as_deref(),
            Some("abc")
        );
        assert!(session_of(Path::new("/mock/out/abc.tmp")).is_none());
    }
}
