//! B22 (owner request 2026-09-29): Claude Code's default system prompt, kept per Claude Code version.
//!
//! MEASURED on 2.1.285 (this repo's own session transcript): every API call writes a
//! `prompt_snapshot` attachment whose `systemPrompt` is the WHOLE prompt text, as an array of
//! sections, and the record carries the Claude Code `version`. So nothing has to be pulled out of
//! the installed bundle. When a session started WITHOUT a system prompt file (the chip on
//! `sys: default`) records its first snapshot, the frontend asks for it to be kept here, once per
//! version: `<app data>/cc-default-prompts/<version>.txt`. The text is what Claude Code sent from
//! this machine, so its environment sections (working directory, platform, date) are the ones of
//! the session that captured it - the viewer says so.

use std::path::{Path, PathBuf};
use tauri::Manager;

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct DefaultPromptInfo {
    pub version: String,
    pub bytes: u64,
    pub saved_at_ms: u64,
}

fn dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app data dir: {e}"))?;
    Ok(base.join("cc-default-prompts"))
}

/// Only `[0-9A-Za-z.-]` reaches a file name.
pub(crate) fn safe_version(v: &str) -> Option<String> {
    let v = v.trim();
    if v.is_empty()
        || v.len() > 40
        || !v
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return None;
    }
    Some(v.to_string())
}

/// The version and the prompt text of the `prompt_snapshot` record `record_uuid` in `transcript`.
pub(crate) fn snapshot_from_transcript(transcript: &str, record_uuid: &str) -> Option<(String, String)> {
    let needle = format!("\"uuid\":\"{record_uuid}\"");
    for line in transcript.lines() {
        if !line.contains(&needle) && !line.contains(&format!("\"uuid\": \"{record_uuid}\"")) {
            continue;
        }
        let v: serde_json::Value = serde_json::from_str(line).ok()?;
        if v.get("uuid")?.as_str()? != record_uuid {
            continue;
        }
        let att = v.get("attachment")?;
        if att.get("type")?.as_str()? != "prompt_snapshot" {
            return None;
        }
        let sections: Vec<&str> = att
            .get("systemPrompt")?
            .as_array()?
            .iter()
            .filter_map(|s| s.as_str())
            .collect();
        if sections.is_empty() {
            return None;
        }
        let version = v.get("version")?.as_str()?.to_string();
        return Some((version, sections.join("\n\n")));
    }
    None
}

/// Numeric-aware version order, newest first.
pub(crate) fn version_key(v: &str) -> Vec<u64> {
    v.split(|c: char| !c.is_ascii_digit())
        .filter(|s| !s.is_empty())
        .map(|s| s.parse().unwrap_or(0))
        .collect()
}

fn list_in(dir: &Path) -> Vec<DefaultPromptInfo> {
    let mut out: Vec<DefaultPromptInfo> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let version = name.strip_suffix(".txt")?.to_string();
            let meta = e.metadata().ok()?;
            let saved_at_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            Some(DefaultPromptInfo {
                version,
                bytes: meta.len(),
                saved_at_ms,
            })
        })
        .collect();
    out.sort_by_key(|p| std::cmp::Reverse(version_key(&p.version)));
    out
}

/// Keep the snapshot `record_uuid` of this session as its version's default prompt, unless that
/// version is already kept. Returns the version when it was newly saved.
#[tauri::command]
pub async fn capture_default_prompt(
    app: tauri::AppHandle,
    working_dir: String,
    uuid: String,
    record_uuid: String,
) -> Result<Option<String>, String> {
    let path = crate::resume::transcript_path(&working_dir, &uuid)?;
    let target_dir = dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let text = std::fs::read_to_string(&path).map_err(|e| format!("read transcript: {e}"))?;
        let Some((version, prompt)) = snapshot_from_transcript(&text, &record_uuid) else {
            return Ok(None);
        };
        let Some(safe) = safe_version(&version) else {
            return Ok(None);
        };
        let file = target_dir.join(format!("{safe}.txt"));
        if file.exists() {
            return Ok(None);
        }
        std::fs::create_dir_all(&target_dir).map_err(|e| format!("create dir: {e}"))?;
        crate::atomic_write::write_atomic(&file, prompt.as_bytes()).map_err(|e| format!("write: {e}"))?;
        Ok(Some(safe))
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

#[tauri::command]
pub async fn list_default_prompts(app: tauri::AppHandle) -> Result<Vec<DefaultPromptInfo>, String> {
    let d = dir(&app)?;
    Ok(list_in(&d))
}

#[tauri::command]
pub async fn read_default_prompt(app: tauri::AppHandle, version: String) -> Result<Option<String>, String> {
    let Some(safe) = safe_version(&version) else {
        return Ok(None);
    };
    let file = dir(&app)?.join(format!("{safe}.txt"));
    match std::fs::read_to_string(&file) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("read: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINE: &str = r##"{"parentUuid":"p","attachment":{"type":"prompt_snapshot","systemPrompt":["You are an interactive agent.","# Tone\nBe brief."]},"type":"attachment","uuid":"rec-1","version":"2.1.285"}"##;

    #[test]
    fn reads_the_version_and_the_whole_prompt_of_that_record() {
        let t = format!("{{\"uuid\":\"other\"}}\n{LINE}\n");
        let (v, p) = snapshot_from_transcript(&t, "rec-1").unwrap();
        assert_eq!(v, "2.1.285");
        assert_eq!(p, "You are an interactive agent.\n\n# Tone\nBe brief.");
        assert!(snapshot_from_transcript(&t, "missing").is_none());
    }

    #[test]
    fn a_version_is_a_safe_file_name_or_nothing() {
        assert_eq!(safe_version("2.1.285").as_deref(), Some("2.1.285"));
        assert_eq!(safe_version("../../etc"), None);
        assert_eq!(safe_version(""), None);
    }

    #[test]
    fn newest_version_first_by_number_not_by_text() {
        let dir = std::env::temp_dir().join(format!("lc-ccdp-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for v in ["2.1.9", "2.1.285", "2.1.30"] {
            std::fs::write(dir.join(format!("{v}.txt")), "x").unwrap();
        }
        let got: Vec<String> = list_in(&dir).into_iter().map(|i| i.version).collect();
        assert_eq!(got, vec!["2.1.285", "2.1.30", "2.1.9"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
