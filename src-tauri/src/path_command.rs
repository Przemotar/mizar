//! O0067 (his pick 27.11: a Settings switch, off by default): Settings > Interface "Add the mizar
//! command to PATH". On, a small `mizar` command starts this Mizar with its arguments (a running one
//! takes them, `control.rs`), so `mizar --resume <id>` works in any new terminal and Claude Code's
//! exit hint names it (B623, `sessions/resume_hint.rs`). The installers never change PATH; only this
//! switch does, for this user only:
//! - Windows: `%LOCALAPPDATA%\Mizar\bin\mizar.cmd`, that folder on the user's PATH (HKCU\Environment).
//! - macOS: `~/.local/bin/mizar`, that folder on PATH through one marked line in `~/.zprofile`.
//!
//! Off removes the command and the PATH entry again. The command names the exe it was written by;
//! each start rewrites it when the app moved (`refresh`).

use std::path::{Path, PathBuf};

/// The command's name (one program name: Claude Code's hint takes no path, `resume_hint.rs`).
const COMMAND: &str = "mizar";
/// The line `~/.zprofile` carries while the switch is on (macOS); removed whole when it goes off.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const PROFILE_LINE: &str = "export PATH=\"$HOME/.local/bin:$PATH\" # added by Mizar: the mizar command";

/// The folder the command lives in.
fn bin_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    return dirs::data_local_dir().map(|d| d.join("Mizar").join("bin"));
    #[cfg(not(windows))]
    return crate::model::user_home().map(|d| d.join(".local").join("bin"));
}

fn command_file(dir: &Path) -> PathBuf {
    dir.join(if cfg!(windows) {
        format!("{COMMAND}.cmd")
    } else {
        COMMAND.to_string()
    })
}

/// The command's text: start `exe` with the arguments and return at once (a GUI app; a batch file
/// would wait for it). macOS: through `open -n` on the app bundle when there is one, so a running
/// Mizar receives them.
fn command_text(exe: &Path) -> String {
    if cfg!(windows) {
        return format!("@echo off\r\nstart \"\" \"{}\" %*\r\n", exe.display());
    }
    match app_bundle(exe) {
        Some(app) => format!("#!/bin/sh\nexec open -n \"{}\" --args \"$@\"\n", app.display()),
        None => format!("#!/bin/sh\n\"{}\" \"$@\" >/dev/null 2>&1 &\n", exe.display()),
    }
}

/// `.../Mizar.app/Contents/MacOS/Mizar` -> `.../Mizar.app`.
fn app_bundle(exe: &Path) -> Option<PathBuf> {
    let app = exe.parent()?.parent()?.parent()?;
    (app.extension().is_some_and(|e| e == "app")).then(|| app.to_path_buf())
}

fn same_dir(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        s.trim()
            .trim_end_matches(['\\', '/'])
            .replace('/', "\\")
            .to_lowercase()
    };
    !a.trim().is_empty() && norm(a) == norm(b)
}

/// A PATH list with `dir` in it (appended once; an entry already there stays where it is).
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
fn path_with(list: &str, dir: &str, sep: char) -> String {
    if list.split(sep).any(|e| same_dir(e, dir)) {
        return list.to_string();
    }
    let base = list.trim_end_matches(sep);
    if base.is_empty() {
        dir.to_string()
    } else {
        format!("{base}{sep}{dir}")
    }
}

/// A PATH list without `dir` (every spelling of it); the other entries untouched, in order.
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
fn path_without(list: &str, dir: &str, sep: char) -> String {
    list.split(sep)
        .filter(|e| !same_dir(e, dir))
        .collect::<Vec<_>>()
        .join(&sep.to_string())
}

/// `~/.zprofile` with the marked line (added once) or without it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn profile_text(text: &str, on: bool) -> String {
    let rest: Vec<&str> = text.lines().filter(|l| l.trim() != PROFILE_LINE).collect();
    let mut out = rest.join("\n");
    if on {
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(PROFILE_LINE);
    }
    if !out.is_empty() {
        out.push('\n');
    }
    out
}

#[cfg(windows)]
mod user_path {
    //! The user's own PATH (HKCU\Environment\Path), read and written as it is stored (its type kept,
    //! `%VAR%` entries unexpanded), then announced so new terminals see it.
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
        KEY_SET_VALUE, REG_EXPAND_SZ,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    fn open(access: u32) -> Result<HKEY, String> {
        let mut key: HKEY = std::ptr::null_mut();
        let sub = wide("Environment");
        let rc = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, sub.as_ptr(), 0, access, &mut key) };
        if rc == ERROR_SUCCESS {
            Ok(key)
        } else {
            Err(format!("could not open the user's environment (error {rc})"))
        }
    }

    /// The stored value and its type; none yet = empty, REG_EXPAND_SZ.
    pub(super) fn read() -> Result<(String, u32), String> {
        let key = open(KEY_READ)?;
        let name = wide("Path");
        let (mut ty, mut len) = (0u32, 0u32);
        let mut rc = unsafe {
            RegQueryValueExW(
                key,
                name.as_ptr(),
                std::ptr::null(),
                &mut ty,
                std::ptr::null_mut(),
                &mut len,
            )
        };
        let mut buf = vec![0u16; (len as usize).div_ceil(2) + 1];
        if rc == ERROR_SUCCESS {
            rc = unsafe {
                RegQueryValueExW(
                    key,
                    name.as_ptr(),
                    std::ptr::null(),
                    &mut ty,
                    buf.as_mut_ptr().cast(),
                    &mut len,
                )
            };
        }
        unsafe { RegCloseKey(key) };
        if rc == ERROR_FILE_NOT_FOUND {
            return Ok((String::new(), REG_EXPAND_SZ));
        }
        if rc != ERROR_SUCCESS {
            return Err(format!("could not read the user's PATH (error {rc})"));
        }
        let chars = (len as usize / 2).min(buf.len());
        let text = String::from_utf16_lossy(&buf[..chars]);
        Ok((text.trim_end_matches('\0').to_string(), ty))
    }

    pub(super) fn write(value: &str, ty: u32) -> Result<(), String> {
        let key = open(KEY_SET_VALUE)?;
        let (name, data) = (wide("Path"), wide(value));
        let rc = unsafe {
            RegSetValueExW(
                key,
                name.as_ptr(),
                0,
                ty,
                data.as_ptr().cast(),
                (data.len() * 2) as u32,
            )
        };
        unsafe { RegCloseKey(key) };
        if rc != ERROR_SUCCESS {
            return Err(format!("could not write the user's PATH (error {rc})"));
        }
        // new terminals (Explorer's children) read the changed PATH
        let env = wide("Environment");
        unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                0,
                env.as_ptr() as isize,
                SMTO_ABORTIFHUNG,
                2000,
                std::ptr::null_mut(),
            );
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn profile_file() -> Option<PathBuf> {
    crate::model::user_home().map(|h| h.join(".zprofile"))
}

/// Is the folder on the PATH new terminals get?
fn dir_on_path(dir: &Path) -> bool {
    let d = dir.to_string_lossy();
    #[cfg(windows)]
    return user_path::read().is_ok_and(|(list, _)| list.split(';').any(|e| same_dir(e, &d)));
    #[cfg(target_os = "macos")]
    return profile_file()
        .and_then(|f| std::fs::read_to_string(f).ok())
        .is_some_and(|t| t.lines().any(|l| l.trim() == PROFILE_LINE))
        || std::env::var("PATH").is_ok_and(|p| p.split(':').any(|e| same_dir(e, &d)));
    #[cfg(not(any(windows, target_os = "macos")))]
    return std::env::var("PATH").is_ok_and(|p| p.split(':').any(|e| same_dir(e, &d)));
}

/// The switch: the command is there and its folder is on PATH.
pub(crate) fn is_on() -> bool {
    bin_dir().is_some_and(|d| command_file(&d).is_file() && dir_on_path(&d))
}

fn set_path(dir: &Path, on: bool) -> Result<(), String> {
    let d = dir.to_string_lossy();
    #[cfg(windows)]
    {
        let (list, ty) = user_path::read()?;
        let next = if on {
            path_with(&list, &d, ';')
        } else {
            path_without(&list, &d, ';')
        };
        if next != list {
            user_path::write(&next, ty)?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = &d;
        let f = profile_file().ok_or("no home folder")?;
        let text = std::fs::read_to_string(&f).unwrap_or_default();
        let next = profile_text(&text, on);
        if next != text {
            crate::atomic_write::write_atomic(&f, next.as_bytes())
                .map_err(|e| format!("could not write {}: {e}", f.display()))?;
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = (&d, on);
    Ok(())
}

fn write_command(dir: &Path) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("could not find Mizar's own program: {e}"))?;
    std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    let file = command_file(dir);
    let text = command_text(&exe);
    if std::fs::read_to_string(&file).ok().as_deref() != Some(text.as_str()) {
        std::fs::write(&file, &text).map_err(|e| format!("could not write {}: {e}", file.display()))?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("could not make {} runnable: {e}", file.display()))?;
    }
    Ok(())
}

/// B900: at the uninstall: the command goes when it starts `exe`, the program that goes.
pub(crate) fn remove_if_mine(exe: &Path) {
    let mine = bin_dir()
        .and_then(|d| std::fs::read_to_string(command_file(&d)).ok())
        .is_some_and(|text| text == command_text(exe));
    if mine {
        let _ = set(false);
    }
}

/// Turn the switch on or off.
pub(crate) fn set(on: bool) -> Result<(), String> {
    let dir = bin_dir().ok_or("no folder for the mizar command")?;
    if on {
        write_command(&dir)?;
        set_path(&dir, true)
    } else {
        set_path(&dir, false)?;
        match std::fs::remove_file(command_file(&dir)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("could not remove the mizar command: {e}")),
        }
    }
}

/// B760: should this start rewrite the command? Only when the program it names is gone (the Mizar
/// that wrote it moved), and never from the audit twin: any other build that merely starts (a dev
/// or test build, the audit instance) took the user's `mizar` over. Pure.
pub(crate) fn should_refresh(command: &str, current_exe: &Path, exists: impl Fn(&Path) -> bool) -> bool {
    let me = current_exe
        .display()
        .to_string()
        .replace('\\', "/")
        .to_lowercase();
    if me.contains("/target/audit/") {
        return false;
    }
    let named = command
        .split('"')
        .skip(1)
        .step_by(2)
        .find(|q| !q.is_empty() && !q.starts_with('$'));
    match named {
        Some(p) => !exists(Path::new(p)),
        None => true,
    }
}

/// At start: a command written by a Mizar that has moved (an update, another build) names this one.
pub(crate) fn refresh() {
    let Some(dir) = bin_dir() else { return };
    let Ok(text) = std::fs::read_to_string(command_file(&dir)) else {
        return;
    };
    let Ok(me) = std::env::current_exe() else { return };
    if !should_refresh(&text, &me, |p| p.exists()) {
        return;
    }
    if let Err(e) = write_command(&dir) {
        log::warn!("[path-command] could not refresh the mizar command: {e}");
    }
}

/// Settings: is "Add the mizar command to PATH" on?
#[tauri::command]
pub(crate) async fn path_command_get() -> bool {
    is_on()
}

/// Settings: turn "Add the mizar command to PATH" on or off. Rejects with a readable reason.
#[tauri::command]
pub(crate) async fn path_command_set(on: bool) -> Result<(), String> {
    set(on)
}

#[cfg(test)]
mod tests {
    use super::*;

    // O0067: the folder joins PATH once and leaves it whole, every other entry untouched, in order
    // B760 (the 0.2 code review): a build that merely starts does not take the user's command over
    #[test]
    fn b760_the_command_is_rewritten_only_when_its_program_is_gone() {
        let win = r#"@echo off"#.to_string() + "\r\n" + r#"start "" "C:\Apps\Mizar\mizar.exe" %*"#;
        let sh = r#"#!/bin/sh
exec open -n "/Applications/Mizar.app" --args "$@"
"#;
        let dev = Path::new("C:/src/mizar/src-tauri/target/release/claude-launcher.exe");
        assert!(
            !should_refresh(&win, dev, |_| true),
            "the installed program is there: keep it"
        );
        assert!(
            should_refresh(&win, dev, |_| false),
            "the program moved: this one takes over"
        );
        assert!(!should_refresh(sh, dev, |_| true));
        assert!(should_refresh(sh, dev, |_| false));
        let audit = Path::new("C:/src/mizar/src-tauri/target/audit/release/claude-launcher-audit.exe");
        assert!(
            !should_refresh(&win, audit, |_| false),
            "the audit twin never takes it"
        );
        assert!(
            should_refresh("garbage", dev, |_| true),
            "no program named: write a good one"
        );
    }

    #[test]
    fn o0067_path_list_gains_and_loses_the_folder() {
        let dir = r"C:\mock\Mizar\bin";
        let list = r"%USERPROFILE%\bin;C:\tools";
        let on = path_with(list, dir, ';');
        assert_eq!(on, r"%USERPROFILE%\bin;C:\tools;C:\mock\Mizar\bin");
        assert_eq!(path_with(&on, r"c:\mock\mizar\bin\", ';'), on); // already there, any spelling
        assert_eq!(path_without(&on, dir, ';'), list);
        assert_eq!(path_with("", dir, ';'), dir);
        assert_eq!(path_without("C:/mock/Mizar/bin;C:\\tools", dir, ';'), "C:\\tools");
    }

    // O0067 (macOS): one marked line in ~/.zprofile, added once, removed whole; his lines stay
    #[test]
    fn o0067_profile_line_added_once_and_removed_whole() {
        let his = "export EDITOR=vim\n";
        let on = profile_text(his, true);
        assert_eq!(on, format!("export EDITOR=vim\n{PROFILE_LINE}\n"));
        assert_eq!(profile_text(&on, true), on);
        assert_eq!(profile_text(&on, false), his);
        assert_eq!(profile_text("", false), "");
    }

    // O0067: the command starts this Mizar with the arguments and returns at once
    #[test]
    fn o0067_the_command_starts_this_mizar_with_its_arguments() {
        let text = command_text(Path::new("/opt/mock/Mizar.app/Contents/MacOS/Mizar"));
        if cfg!(windows) {
            assert!(
                text.contains("start \"\" \"/opt/mock/Mizar.app/Contents/MacOS/Mizar\" %*"),
                "{text}"
            );
        } else {
            assert!(
                text.contains("exec open -n \"/opt/mock/Mizar.app\" --args \"$@\""),
                "{text}"
            );
        }
        assert_eq!(app_bundle(Path::new("/opt/mock/bin/mizar-dev")), None);
    }
}
