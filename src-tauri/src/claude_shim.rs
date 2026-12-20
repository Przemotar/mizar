//! B867: Claude Code installed by npm, pnpm or yarn on Windows. `claude` is then a `claude.cmd` whose
//! cmd.exe stays between Mizar and Claude Code: in a pane it hung (measured, see `path.rs`), and a kill
//! ended cmd.exe alone (B861). The shim names the package's `claude.exe`, so that one is started.
//!
//! The package ships a placeholder there (a text file) that its install script replaces with the
//! platform's program; where the script did not run (pnpm, npm 12 without approval) the program still
//! lies in the platform package beside it.
use std::path::{Path, PathBuf};

#[cfg(target_arch = "aarch64")]
const PLATFORM_PACKAGE: &str = "claude-code-win32-arm64";
#[cfg(not(target_arch = "aarch64"))]
const PLATFORM_PACKAGE: &str = "claude-code-win32-x64";

/// The program a `claude.cmd` starts, or None when the shim is not a package manager's, or no real
/// program is installed behind it.
pub(crate) fn exe_behind_shim(shim: &Path) -> Option<PathBuf> {
    let named = named_exe(&std::fs::read_to_string(shim).ok()?, shim.parent()?)?;
    if is_program(&named) {
        return Some(named);
    }
    // `<package>/bin/claude.exe`; pnpm links the package, and its real folder has the neighbours
    let package = named.parent()?.parent()?.to_path_buf();
    let real = std::fs::read_link(&package).unwrap_or_else(|_| package.clone());
    [package, real]
        .iter()
        .flat_map(|p| {
            [
                Some(p.join("node_modules").join("@anthropic-ai")),
                p.parent().map(Path::to_path_buf),
            ]
        })
        .flatten()
        .map(|scope| scope.join(PLATFORM_PACKAGE).join("claude.exe"))
        .find(|p| is_program(p))
}

/// The quoted `...\claude.exe` in a shim, its own-folder variable (`%dp0%` by npm, `%~dp0` by pnpm and
/// yarn) filled in. Pure.
fn named_exe(shim: &str, dir: &Path) -> Option<PathBuf> {
    let named = shim
        .split('"')
        .find(|s| s.to_ascii_lowercase().ends_with("claude.exe"))?;
    let below = named
        .strip_prefix("%dp0%")
        .or_else(|| named.strip_prefix("%~dp0"));
    let Some(below) = below else {
        return Some(PathBuf::from(named));
    };
    let mut path = dir.to_path_buf();
    for part in below.split(['\\', '/']).filter(|p| !p.is_empty() && *p != ".") {
        match part {
            ".." => drop(path.pop()),
            p => path.push(p),
        }
    }
    Some(path)
}

/// A Windows program, not the package's text placeholder.
fn is_program(path: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 2];
    std::fs::File::open(path).is_ok_and(|mut f| f.read_exact(&mut head).is_ok()) && &head == b"MZ"
}

#[cfg(test)]
mod tests {
    use super::*;

    const NPM: &str = "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe\"   %*\r\n";
    const PNPM: &str = "@SETLOCAL\r\n@\"%~dp0\\global\\5\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe\"   %*\r\n";
    const STUB: &[u8] = b"echo 'claude native binary not installed'";

    fn home(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("lc-b867-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn put(path: PathBuf, body: &[u8]) -> PathBuf {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, body).unwrap();
        path
    }

    #[test]
    fn b867_the_program_behind_an_npm_and_a_pnpm_shim() {
        for (tag, shim, at) in [
            ("npm", NPM, "node_modules"),
            ("pnpm", PNPM, "global/5/node_modules"),
        ] {
            let dir = home(tag);
            let cmd = put(dir.join("claude.cmd"), shim.as_bytes());
            assert_eq!(exe_behind_shim(&cmd), None, "{tag}: nothing installed behind it");
            let scope = dir.join(at).join("@anthropic-ai");
            let exe = put(
                scope.join("claude-code").join("bin").join("claude.exe"),
                b"MZ program",
            );
            assert_eq!(exe_behind_shim(&cmd), Some(exe.clone()), "{tag}");
            // the install script did not run: the placeholder stays, the platform package has it
            std::fs::write(&exe, STUB).unwrap();
            assert_eq!(
                exe_behind_shim(&cmd),
                None,
                "{tag}: the placeholder is no program"
            );
            let beside = put(scope.join(PLATFORM_PACKAGE).join("claude.exe"), b"MZ program");
            assert_eq!(exe_behind_shim(&cmd), Some(beside.clone()), "{tag}: hoisted");
            std::fs::remove_file(beside).unwrap();
            let nested = scope
                .join("claude-code/node_modules/@anthropic-ai")
                .join(PLATFORM_PACKAGE);
            let nested = put(nested.join("claude.exe"), b"MZ program");
            assert_eq!(exe_behind_shim(&cmd), Some(nested), "{tag}: nested");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn b867_another_shim_is_left_alone() {
        let dir = home("other");
        let cmd = put(dir.join("claude.cmd"), b"@node \"%~dp0\\my-wrapper.js\" %*\r\n");
        assert_eq!(exe_behind_shim(&cmd), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
