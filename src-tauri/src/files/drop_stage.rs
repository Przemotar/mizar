//! B772: a file dropped from a folder macOS guards (Downloads, Desktop, Documents, iCloud, a volume)
//! is copied here first, so the session reads Mizar's copy and macOS asks for no folder.

/// B772 (his question 2.12, Mac): a file dropped from Downloads, Desktop, Documents, iCloud or a
/// volume reached the session as its PATH, and the `claude` child that read it made macOS ask for the
/// whole folder in Mizar's name (a drop is consent for the file, given to the app it was dropped on,
/// not to its children). The page reads the dropped `File` (WebKit may) and hands its bytes here;
/// the copy's path goes to the session instead. Raw bytes over IPC; `x-file-name` carries the name,
/// percent-encoded.
#[tauri::command]
pub(crate) async fn stage_dropped_file(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file as raw bytes".into());
    };
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .unwrap_or_default();
    let bytes = bytes.clone();
    let dir = crate::app_identity::state_dir()
        .ok_or("no home folder")?
        .join(STAGED_DIR);
    tauri::async_runtime::spawn_blocking(move || write_staged(&dir, &name, &bytes, chrono::Local::now()))
        .await
        .map_err(|e| format!("stage_dropped_file task: {e}"))?
}

/// B772: where dropped copies go, under Mizar's state folder; a week old, they are pruned.
pub(crate) const STAGED_DIR: &str = "drops";

/// B772: `%xx` sequences back to bytes, then UTF-8 (lossy). Pure.
pub(crate) fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = |c: u8| (c as char).to_digit(16);
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// B772: the dropped file's name as one safe path component: the last component only, separators
/// and control characters replaced, no leading dot, at most 120 characters. Pure.
pub(crate) fn staged_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = last
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, ':' | '/' | '\\') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.');
    let short: String = trimmed.chars().take(120).collect();
    if short.is_empty() {
        "dropped-file".into()
    } else {
        short
    }
}

/// B772: write the copy as `<dir>/<yyyymmdd-HHMMSS>-<name>` (a second drop of the same name in the
/// same second is prefixed `2-`, `3-` ...: `2-<yyyymmdd-HHMMSS>-<name>`) and return its absolute
/// path; files a week old go first.
pub(crate) fn write_staged(
    dir: &std::path::Path,
    name: &str,
    bytes: &[u8],
    now: chrono::DateTime<chrono::Local>,
) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("create {dir:?}: {e}"))?;
    crate::file_prune::prune_older_than(dir, crate::file_prune::KEEP_PASTED_FOR);
    let stem = format!("{}-{}", now.format("%Y%m%d-%H%M%S"), staged_name(name));
    let mut target = dir.join(&stem);
    let mut n = 2;
    while target.exists() {
        target = dir.join(format!("{n}-{stem}"));
        n += 1;
    }
    std::fs::write(&target, bytes).map_err(|e| format!("write {target:?}: {e}"))?;
    Ok(target.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b772_the_name_is_one_safe_component() {
        assert_eq!(staged_name("report.pdf"), "report.pdf");
        assert_eq!(staged_name("../../etc/passwd"), "passwd");
        assert_eq!(staged_name("a\\b\\c.txt"), "c.txt");
        assert_eq!(staged_name(".hidden"), "hidden");
        assert_eq!(staged_name("a:b\u{7}.png"), "a_b_.png");
        assert_eq!(staged_name(""), "dropped-file");
        assert_eq!(staged_name("..."), "dropped-file");
        assert_eq!(staged_name(&"x".repeat(300)).chars().count(), 120);
    }

    #[test]
    fn b772_percent_decoding_reads_what_encodeuricomponent_wrote() {
        assert_eq!(percent_decode("Faktura%20nr%201.pdf"), "Faktura nr 1.pdf");
        assert_eq!(percent_decode("caf%C3%A9%20%C3%BC.png"), "café ü.png");
        assert_eq!(percent_decode("50%"), "50%");
        assert_eq!(percent_decode("%zz%4"), "%zz%4");
        assert_eq!(percent_decode("é%"), "é%");
    }

    #[test]
    fn b772_the_copy_is_written_with_a_stamp_and_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("b772-{}", uuid::Uuid::new_v4()));
        let now = chrono::Local::now();
        let a = write_staged(&dir, "doc.pdf", b"one", now).unwrap();
        let b = write_staged(&dir, "doc.pdf", b"two", now).unwrap();
        assert_ne!(a, b);
        assert!(a.ends_with(&format!("{}-doc.pdf", now.format("%Y%m%d-%H%M%S"))));
        // B828: the second copy's name is the first one's with `2-` in front, as the doc says
        let first = std::path::Path::new(&a)
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert_eq!(
            std::path::Path::new(&b).file_name().unwrap().to_string_lossy(),
            format!("2-{first}")
        );
        assert_eq!(std::fs::read(&a).unwrap(), b"one");
        assert_eq!(std::fs::read(&b).unwrap(), b"two");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
