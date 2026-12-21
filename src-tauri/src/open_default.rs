// T1848 - "Open in default app" in the file preview: hand the previewed file to the OS's own
// handler for its type (an .html to the browser, an .md to the editor the user picked, ...).
//
// Windows: ShellExecuteW with the "open" verb - the call Explorer makes on a double click. It
// returns a code instead of spawning a console, so a failure (no app associated, access denied)
// comes back as a message the panel can show. `cmd /C start` would need quoting for `&` and `^`
// in paths and reports nothing. macOS: `open`; elsewhere: `xdg-open`; both exit non-zero when no
// handler exists, and their stderr is returned verbatim.

use std::path::Path;

/// Refuse what the OS should never be asked to open: a relative path (whose directory would be
/// the launcher's own cwd), or something that is not an existing file.
pub(crate) fn check_openable(path: &str) -> Result<(), String> {
    let p = Path::new(path.trim());
    if path.trim().is_empty() {
        return Err("No file to open.".into());
    }
    // B273: no stat of a UNC / device path (an SMB probe leaks the NTLM hash).
    crate::path::refuse_remote_path(path)?;
    if !p.is_absolute() {
        return Err(format!("Not an absolute path: {path}"));
    }
    if !p.exists() {
        return Err(format!("The file no longer exists: {path}"));
    }
    if !p.is_file() {
        return Err(format!("Not a file: {path}"));
    }
    Ok(())
}

/// B46: open an existing absolute FOLDER in the system file manager. ShellExecute's "open" on a
/// folder is Explorer's double click; `open` on macOS shows it in Finder.
/// SEC D (security review 2026-11-27, D0028): on macOS `open` on a bundle folder (`A.app`) LAUNCHES
/// it, so a bundle is revealed (selected in Finder) instead.
pub(crate) fn open_dir_with_os(dir: &Path) -> Result<(), String> {
    crate::path::refuse_remote_path(&dir.to_string_lossy())?;
    if !dir.is_absolute() {
        return Err(format!("Not an absolute path: {}", dir.display()));
    }
    if !dir.is_dir() {
        return Err(format!("Not a folder: {}", dir.display()));
    }
    if cfg!(target_os = "macos") && is_mac_bundle(&dir.to_string_lossy()) {
        return reveal_with_os(&dir.to_string_lossy());
    }
    open_with_os(&as_folder(&dir.to_string_lossy()))
}

/// B900: a folder's path with its separator at the end. ShellExecute looks for `docs\setup.exe` beside
/// a `docs\setup` it is given without one.
fn as_folder(dir: &str) -> String {
    if dir.ends_with(std::path::is_separator) {
        return dir.to_string();
    }
    format!("{dir}{}", std::path::MAIN_SEPARATOR)
}

/// SEC D: folder types macOS treats as one launchable or installable item.
const MAC_BUNDLES: &[&str] = &[
    "app",
    "bundle",
    "framework",
    "plugin",
    "kext",
    "pkg",
    "mpkg",
    "workflow",
    "action",
    "prefpane",
    "saver",
    "qlgenerator",
    "appex",
    "xpc",
    "systemextension",
    "mdimporter",
    "service",
];

/// Is `path` (a folder) a macOS bundle? The extension decides, case-insensitive, a trailing slash
/// allowed.
pub(crate) fn is_mac_bundle(path: &str) -> bool {
    extension_of(path, false).is_some_and(|e| MAC_BUNDLES.contains(&e.as_str()))
}

/// SEC D (security review 2026-11-27, D0028; B273 before it): "Open in default app" hands a file a
/// model may have written to the OS. A list of what the OS would RUN always missed some (`.py` ran
/// through an installed Python), so only types that are shown, never run, open directly: documents,
/// images, plain text and media. Everything else - code, scripts, programs, archives, unknown or no
/// extension - is revealed in its folder, selected, and nothing is run.
const OPENS_DIRECTLY: &[&str] = &[
    // documents (no macro-enabled Office types: .docm / .xlsm / .pptm are revealed)
    "pdf", "docx", "doc", "xlsx", "xls", "pptx", "ppt", "odt", "ods", "odp", "rtf", "epub", "html", "htm",
    // plain text
    "md", "markdown", "txt", "json", "jsonl", "csv", "tsv", "log", "yaml", "yml", "toml", "xml",
    // images
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "tif", "tiff", "heic", "avif",
    // media
    "mp4", "webm", "mov", "m4v", "mkv", "mp3", "wav", "m4a", "ogg", "flac",
];

/// The lower-case extension of the last path segment. Windows drops trailing dots and spaces from
/// a name (`a.exe.` opens `a.exe`), so they are dropped here too.
fn extension_of(path: &str, windows: bool) -> Option<String> {
    let trimmed = path.trim().trim_end_matches(['/', '\\']);
    let name = trimmed.rsplit(['/', '\\']).next().unwrap_or("");
    let name = if windows {
        name.trim_end_matches(['.', ' '])
    } else {
        name
    };
    let (stem, ext) = name.rsplit_once('.')?;
    (!stem.is_empty() || !ext.is_empty()).then(|| ext.to_ascii_lowercase())
}

/// Does "Open in default app" hand `path` to the OS (a type that is shown, never run)? `windows`
/// picks the OS's name rules so the classifier is testable on either OS.
pub(crate) fn opens_directly_for(path: &str, windows: bool) -> bool {
    extension_of(path, windows).is_some_and(|e| OPENS_DIRECTLY.contains(&e.as_str()))
}

/// Open `path` with the OS default application for its type - only a document, an image, plain
/// text or media; any other file is revealed in its folder (selected) and the message says so. A
/// folder opens in the file manager (a macOS bundle is revealed: `open_dir_with_os`).
#[tauri::command]
pub(crate) async fn open_in_default_app(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::path::refuse_remote_path(path.trim())?;
        // B777 (Mac code review 2.12): classify what will be OPENED, not the link's name - a
        // `notes.md` linking to `x.command` passed as text, a folder link `docs` -> `Foo.app` passed
        // the bundle check, and `open` follows links. (Not on Windows: canonicalize answers `\\?\`.)
        let resolved = resolve_link(path.trim());
        let trimmed = resolved.as_str();
        crate::path::refuse_remote_path(trimmed)?;
        let p = Path::new(trimmed);
        if p.is_absolute() && p.is_dir() {
            return open_dir_with_os(p);
        }
        check_openable(trimmed)?;
        if !opens_directly_for(trimmed, cfg!(windows)) {
            reveal_with_os(trimmed)?;
            let name = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
            return Err(format!(
                "{name} is not a document, image or plain text, so it was not opened; it is shown in its folder instead."
            ));
        }
        open_with_os(trimmed)
    })
    .await
    .map_err(|e| format!("open_in_default_app: {e}"))?
}

/// B777: the path a link leads to (the path itself when it is no link or cannot be resolved);
/// unchanged on Windows.
pub(crate) fn resolve_link(path: &str) -> String {
    if cfg!(windows) {
        return path.to_string();
    }
    std::fs::canonicalize(path)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| path.to_string())
}

/// B392 (report 2026-10-27-1154): show an existing absolute file in the system file manager, the
/// file selected: Explorer on Windows, Finder on macOS, the folder elsewhere. Nothing is opened or
/// run, so an executable type needs no guard here.
#[tauri::command]
pub(crate) async fn reveal_in_file_manager(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        check_openable(&path)?;
        reveal_with_os(path.trim())
    })
    .await
    .map_err(|e| format!("reveal_in_file_manager: {e}"))?
}

/// Explorer's own argument for "open the folder with this item selected". The path goes in quotes
/// after the comma, exactly as Explorer parses it (a path with a space split otherwise); a Windows
/// path cannot hold a `"`.
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
pub(crate) fn explorer_select_arg(path: &str) -> String {
    format!("/select,\"{}\"", path.replace('/', "\\"))
}

#[cfg(windows)]
fn reveal_with_os(path: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    // `raw_arg`: Rust's own quoting would wrap the whole `/select,...` and Explorer would not parse
    // it. Explorer exits 1 even when it showed the folder, so only a failed start is an error.
    std::process::Command::new("explorer.exe")
        .raw_arg(explorer_select_arg(path))
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not start Explorer: {e}"))
}

#[cfg(not(windows))]
fn reveal_with_os(path: &str) -> Result<(), String> {
    if cfg!(target_os = "macos") {
        let out = std::process::Command::new("open")
            .args(["-R", path])
            .output()
            .map_err(|e| format!("Could not run open: {e}"))?;
        if out.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!("Could not show {path} in Finder: {stderr}"));
    }
    let parent = Path::new(path)
        .parent()
        .ok_or_else(|| format!("No folder to show for {path}"))?;
    open_dir_with_os(parent)
}

#[cfg(windows)]
fn open_with_os(path: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let wide = |s: &std::ffi::OsStr| s.encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let verb = wide(std::ffi::OsStr::new("open"));
    let file = wide(std::ffi::OsStr::new(path));
    // SAFETY: both buffers are NUL-terminated and outlive the call; null = no parameters / dir.
    let code = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    } as isize;
    // Documented contract: a value greater than 32 is success; the rest are error codes.
    if code > 32 {
        Ok(())
    } else {
        Err(shell_execute_error(code, path))
    }
}

/// ShellExecute's documented error codes, in words.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn shell_execute_error(code: isize, path: &str) -> String {
    let why = match code {
        0 | 8 => "out of memory or resources",
        2 => "the file was not found",
        3 => "the path was not found",
        5 => "access denied",
        26 => "a sharing violation",
        27 | 31 => "no application is associated with this file type",
        28..=30 => "the application did not answer",
        32 => "a required library was not found",
        _ => "the system refused to open it",
    };
    format!("Could not open {path}: {why} (code {code}).")
}

#[cfg(not(windows))]
fn open_with_os(path: &str) -> Result<(), String> {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    let out = std::process::Command::new(program)
        .arg(path)
        .output()
        .map_err(|e| format!("Could not run {program}: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(format!(
            "Could not open {path}: {program} exited {}{}",
            out.status,
            if stderr.is_empty() {
                String::new()
            } else {
                format!(" - {stderr}")
            }
        ))
    }
}

/// Only web and mail links go to the OS: a `file:`, `javascript:` or custom-scheme link written by a
/// model must never reach ShellExecute.
pub(crate) fn check_url(url: &str) -> Result<(), String> {
    let u = url.trim();
    let lower = u.to_ascii_lowercase();
    let allowed = ["https://", "http://", "mailto:"];
    if u.is_empty() || u.chars().any(|c| c.is_control()) {
        return Err("No link to open.".into());
    }
    if !allowed.iter().any(|p| lower.starts_with(p)) {
        return Err(format!(
            "Only http, https and mailto links open in the browser: {u}"
        ));
    }
    Ok(())
}

/// Open a link from the conversation in the user's default browser (a link in the webview
/// otherwise goes nowhere: `target="_blank"` is not a browser window in Tauri).
#[tauri::command]
pub(crate) async fn open_url(url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        check_url(&url)?;
        open_with_os(url.trim())
    })
    .await
    .map_err(|e| format!("open_url: {e}"))?
}

#[cfg(test)]
mod tests {
    /// B900: `setup.exe` beside a folder `setup` is not what a click on the folder opens.
    #[test]
    fn b900_a_folder_is_opened_with_its_separator() {
        let sep = std::path::MAIN_SEPARATOR;
        assert_eq!(super::as_folder("docs"), format!("docs{sep}"));
        assert_eq!(super::as_folder(&format!("docs{sep}")), format!("docs{sep}"));
    }

    /// B777: a link named like a document leads to a script; the classification sees the script.
    #[cfg(unix)]
    #[test]
    fn b777_a_link_is_judged_by_what_it_leads_to() {
        let dir = std::env::temp_dir().join(format!("b777-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("Foo.app")).unwrap();
        let script = dir.join("x.command");
        std::fs::write(&script, "#!/bin/sh\n").unwrap();
        std::os::unix::fs::symlink(&script, dir.join("notes.md")).unwrap();
        std::os::unix::fs::symlink(dir.join("Foo.app"), dir.join("docs")).unwrap();
        let note = super::resolve_link(&dir.join("notes.md").to_string_lossy());
        assert!(note.ends_with("x.command"), "{note}");
        assert!(!super::opens_directly_for(&note, false));
        let docs = super::resolve_link(&dir.join("docs").to_string_lossy());
        assert!(super::is_mac_bundle(&docs), "{docs}");
        assert_eq!(super::resolve_link("/no/such/file.md"), "/no/such/file.md");
        let _ = std::fs::remove_dir_all(&dir);
    }

    use super::*;

    #[test]
    fn only_web_and_mail_links_reach_the_os() {
        assert!(check_url("https://accounts.google.com/o/oauth2/v2/auth?client_id=1&scope=a+b").is_ok());
        assert!(check_url("HTTP://example.com").is_ok());
        assert!(check_url("mailto:a@b.c").is_ok());
        assert!(check_url("file:///C:/Windows/System32/calc.exe").is_err());
        assert!(check_url("javascript:alert(1)").is_err());
        assert!(check_url("C:\\Windows\\notepad.exe").is_err());
        assert!(check_url("ms-settings:").is_err());
        assert!(check_url("https://a.b/\nx").is_err());
        assert!(check_url("  ").is_err());
    }

    #[test]
    fn refuses_empty_relative_missing_and_directories() {
        assert!(check_openable("  ").is_err());
        assert!(check_openable("relative/file.md")
            .unwrap_err()
            .contains("Not an absolute path"));
        let dir = std::env::temp_dir();
        let missing = dir.join(format!("lc-open-missing-{}.md", uuid::Uuid::new_v4()));
        assert!(check_openable(&missing.to_string_lossy())
            .unwrap_err()
            .contains("no longer exists"));
        assert!(check_openable(&dir.to_string_lossy())
            .unwrap_err()
            .contains("Not a file"));
    }

    #[test]
    fn accepts_an_existing_absolute_file() {
        let f = std::env::temp_dir().join(format!("lc-open-{}.md", uuid::Uuid::new_v4()));
        std::fs::write(&f, "# x").unwrap();
        assert!(check_openable(&f.to_string_lossy()).is_ok());
        let _ = std::fs::remove_file(f);
    }

    #[test]
    fn a_folder_is_opened_only_when_it_is_an_absolute_existing_folder() {
        assert!(open_dir_with_os(Path::new("relative/dir"))
            .unwrap_err()
            .contains("Not an absolute path"));
        let f = std::env::temp_dir().join(format!("lc-open-dir-{}.md", uuid::Uuid::new_v4()));
        std::fs::write(&f, "# x").unwrap();
        assert!(open_dir_with_os(&f).unwrap_err().contains("Not a folder"));
        let _ = std::fs::remove_file(&f);
        let missing = std::env::temp_dir().join(format!("lc-open-dir-missing-{}", uuid::Uuid::new_v4()));
        assert!(open_dir_with_os(&missing).unwrap_err().contains("Not a folder"));
    }

    #[test]
    fn sec_d_only_documents_images_plain_text_and_media_open_directly() {
        for ok in [
            "C:\\x\\a.md",
            "C:\\x\\page.HTML",
            "C:\\x\\notes.txt",
            "C:\\x\\data.json",
            "C:\\x\\a.pdf",
            "C:\\x\\shot.png",
            "C:\\x\\clip.mp4",
            "C:\\x\\a.md. ",
        ] {
            assert!(opens_directly_for(ok, true), "windows: {ok:?}");
        }
        for ok in ["/opt/x/a.md", "/opt/x/a.svg", "/opt/x/r.docx"] {
            assert!(opens_directly_for(ok, false), "mac: {ok:?}");
        }
        // code, scripts, programs, archives, macro documents, no extension: revealed, never opened
        for no in [
            "C:\\x\\run.py",
            "C:\\x\\a.exe",
            "C:\\x\\a.exe.",
            "C:\\x\\s.ps1",
            "C:\\x\\l.lnk",
            "C:\\x\\app.js",
            "C:\\x\\b.bat",
            "C:\\x\\m.docm",
            "C:\\x\\z.zip",
            "C:\\x\\noext",
            "C:\\x\\.env",
        ] {
            assert!(!opens_directly_for(no, true), "windows: {no:?}");
        }
        for no in [
            "/opt/x/A.app",
            "/opt/x/s.sh",
            "/opt/x/run.command",
            "/opt/x/i.pkg",
            "/opt/x/t.rb",
            "/opt/x/readme",
        ] {
            assert!(!opens_directly_for(no, false), "mac: {no:?}");
        }
    }

    #[test]
    fn sec_d_a_macos_bundle_folder_is_revealed_not_launched() {
        for b in [
            "/opt/x/A.app",
            "/opt/x/A.APP/",
            "/opt/x/i.pkg",
            "/opt/x/w.workflow",
            "/opt/x/P.prefPane",
        ] {
            assert!(is_mac_bundle(b), "{b:?}");
        }
        for f in ["/opt/x/folder", "/opt/x/my.project", "/opt/app/sub"] {
            assert!(!is_mac_bundle(f), "{f:?}");
        }
    }

    #[test]
    fn b273_network_paths_are_not_opened() {
        assert!(check_openable("\\\\attacker\\s\\a.md")
            .unwrap_err()
            .contains("network"));
        assert!(open_dir_with_os(Path::new("//attacker/s"))
            .unwrap_err()
            .contains("network"));
    }

    #[test]
    fn b392_explorer_gets_the_file_quoted_after_select() {
        assert_eq!(
            explorer_select_arg("C:\\a b\\x.pdf"),
            "/select,\"C:\\a b\\x.pdf\""
        );
        assert_eq!(explorer_select_arg("C:/a/x.pdf"), "/select,\"C:\\a\\x.pdf\"");
    }

    #[test]
    fn b392_reveal_refuses_what_it_cannot_show() {
        use tauri::async_runtime::block_on;
        for bad in ["", "relative/a.md", "\\\\attacker\\s\\a.md"] {
            assert!(block_on(reveal_in_file_manager(bad.into())).is_err(), "{bad:?}");
        }
        let missing = std::env::temp_dir().join(format!("lc-reveal-missing-{}.md", uuid::Uuid::new_v4()));
        let err = block_on(reveal_in_file_manager(missing.to_string_lossy().into())).unwrap_err();
        assert!(err.contains("no longer exists"), "{err}");
    }

    #[test]
    fn error_codes_read_as_words() {
        assert!(shell_execute_error(31, "a.xyz").contains("no application is associated"));
        assert!(shell_execute_error(5, "a").contains("access denied (code 5)"));
        assert!(shell_execute_error(99, "a").contains("refused"));
    }
}
