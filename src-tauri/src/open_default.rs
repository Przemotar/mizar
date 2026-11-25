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
pub(crate) fn open_dir_with_os(dir: &Path) -> Result<(), String> {
    crate::path::refuse_remote_path(&dir.to_string_lossy())?;
    if !dir.is_absolute() {
        return Err(format!("Not an absolute path: {}", dir.display()));
    }
    if !dir.is_dir() {
        return Err(format!("Not a folder: {}", dir.display()));
    }
    open_with_os(&dir.to_string_lossy())
}

/// B273: file types the OS would RUN rather than show. "Open in default app" on a file a model
/// wrote must never execute it; such a file is revealed in its folder instead. Windows types are
/// what ShellExecute's "open" executes or installs; macOS types are what `open` launches.
const WINDOWS_EXECUTABLE: &[&str] = &[
    "exe",
    "bat",
    "cmd",
    "com",
    "scr",
    "ps1",
    "psm1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "ws",
    "msi",
    "msp",
    "lnk",
    "url",
    "hta",
    "cpl",
    "reg",
    "pif",
    "appref-ms",
    "msc",
    "jar",
    "chm",
    "scf",
];
const MAC_EXECUTABLE: &[&str] = &[
    "app", "command", "tool", "sh", "pkg", "mpkg", "terminal", "workflow", "action", "jar",
];

/// Does opening `path` with the default app run it? `windows` picks the OS's list so the
/// classifier is testable on either OS. Windows drops trailing dots and spaces from a name
/// (`a.exe.` opens `a.exe`), so they are dropped here too; the match ignores case.
pub(crate) fn is_executable_type_for(path: &str, windows: bool) -> bool {
    let trimmed = path.trim().trim_end_matches(['/', '\\']);
    let name = trimmed.rsplit(['/', '\\']).next().unwrap_or("");
    let name = if windows {
        name.trim_end_matches(['.', ' '])
    } else {
        name
    };
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    let ext = ext.to_ascii_lowercase();
    let list = if windows {
        WINDOWS_EXECUTABLE
    } else {
        MAC_EXECUTABLE
    };
    list.contains(&ext.as_str())
}

/// Open `path` with the OS default application for its type. An executable type is never run: its
/// folder opens instead, and the returned message says so.
#[tauri::command]
pub(crate) async fn open_in_default_app(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = path.trim();
        crate::path::refuse_remote_path(trimmed)?;
        if is_executable_type_for(trimmed, cfg!(windows)) && Path::new(trimmed).exists() {
            let parent = Path::new(trimmed.trim_end_matches(['/', '\\']))
                .parent()
                .ok_or_else(|| format!("No folder to show for {trimmed}"))?;
            open_dir_with_os(parent)?;
            return Err(format!(
                "{trimmed} is a program or script, so it was not run; its folder was opened instead."
            ));
        }
        check_openable(&path)?;
        open_with_os(trimmed)
    })
    .await
    .map_err(|e| format!("open_in_default_app: {e}"))?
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
    fn b273_executable_types_are_classified_per_os() {
        for bad in [
            "C:\\x\\a.exe",
            "C:\\x\\a.EXE",
            "C:\\x\\a.exe.",
            "C:\\x\\a.exe . ",
            "C:/x/run.bat",
            "C:\\x\\s.ps1",
            "C:\\x\\l.lnk",
            "C:\\x\\i.msi",
            "C:\\x\\a.appref-ms",
            "C:\\x\\h.hta",
        ] {
            assert!(is_executable_type_for(bad, true), "windows: {bad:?}");
        }
        for bad in [
            "/opt/x/A.app",
            "/opt/x/A.app/",
            "/opt/x/run.command",
            "/opt/x/s.sh",
            "/opt/x/i.pkg",
            "/opt/x/t.terminal",
            "/opt/x/w.workflow",
            "/opt/x/t.tool",
        ] {
            assert!(is_executable_type_for(bad, false), "mac: {bad:?}");
        }
        for ok in [
            "C:\\x\\a.md",
            "C:\\x\\page.html",
            "C:\\x\\noext",
            "C:\\exe\\a.txt",
            "C:\\x\\a.pdf",
        ] {
            assert!(!is_executable_type_for(ok, true), "windows: {ok:?}");
        }
        for ok in ["/opt/x/a.md", "/opt/x/a.js", "/opt/app/readme", "/opt/x/a.png"] {
            assert!(!is_executable_type_for(ok, false), "mac: {ok:?}");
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
