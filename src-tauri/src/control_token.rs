//! Per-launch authentication for the localhost control surfaces (`/orchestrator/*`, `/ui/*`).
//!
//! WHY. The hook server binds `127.0.0.1:<port>` so Claude Code's settings-hook can post permission
//! requests to it. Two other surfaces ride the same port, and until now neither authenticated
//! anything: `/orchestrator/spawn` could start a `claude` session and `/orchestrator/write` could
//! type into one. "Localhost only" is not a trust boundary on a desktop — every process the user
//! runs is on localhost, and a web page the user merely VISITS can POST cross-origin to
//! `127.0.0.1`: the browser refuses to show the reply, but starting an agent needs no reply.
//!
//! THE GATE. Two independent checks, both cheap and both fail-closed:
//!   1. **A per-launch token.** 256 random bits, generated at bind time, never persisted across
//!      launches, written to an owner-only file under the app config dir (`control-token-<port>`;
//!      mode `0600` on Unix, a protected DACL on Windows, see [`owner_acl`]) that only the desktop
//!      user can read, with the active port beside it (`control-port`); both are
//!      removed on a clean exit (B418). Every mutating verb requires it in `X-Launcher-Token`
//!      (or `Authorization: Bearer …`). A browser cannot read that file, so it cannot forge the
//!      header — and a *reply-blind* cross-origin POST can no longer act.
//!   2. **No browser origins.** Our clients (the hook script, the e2e driver, the orchestrator
//!      tooling) never send `Origin` or `Referer`. A browser always does. Any request carrying
//!      either header is refused before it is parsed — defence in depth for the day a token leaks
//!      into a log a page can read.
//!
//! WHAT STAYS OPEN. `GET|POST /orchestrator/health` answers `{"app":"claude-launcher"}` with no
//! token, because the bind doubles as the "is a launcher running?" probe that the orchestrator
//! tooling needs before it decides how to spawn. It leaks nothing beyond the launcher's presence:
//! the live session COUNT moved behind the token, because how busy the owner is at this moment is
//! his, not a visited page's.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub mod owner_acl;

/// The header a client presents the token in. `Authorization: Bearer <token>` is accepted too.
pub const TOKEN_HEADER: &str = "X-Launcher-Token";

/// The one route that answers without a token (presence probe; see the module doc).
pub const OPEN_ROUTE: &str = "/orchestrator/health";

static TOKEN: OnceLock<String> = OnceLock::new();
/// 256 bits from the OS CSPRNG (`uuid` v4 is `getrandom`-backed), hex, no separators.
pub fn generate_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// The token file's name. Per PORT, because a second instance (audit build, worktree build) binds
/// the next free port and must not overwrite the token the first instance is still serving.
pub fn token_file_name(port: u16) -> String {
    format!("control-token-{port}")
}

/// B418 (6): the file naming the port the most recently bound instance serves, next to the token
/// files, so a local client reads the real port instead of assuming the default.
pub const PORT_FILE_NAME: &str = "control-port";

/// What this process wrote (config dir, port), for [`remove_written_files`] at exit.
static WRITTEN: OnceLock<(PathBuf, u16)> = OnceLock::new();

/// Write the token so only this user can read it. Returns the path it landed on.
pub fn write_token_file(config_dir: &Path, port: u16, token: &str) -> std::io::Result<PathBuf> {
    write_private(config_dir, &token_file_name(port), &format!("{token}\n"))
}

/// B418 (6): write the active port, owner-only, next to the token. Last bind wins.
pub fn write_port_file(config_dir: &Path, port: u16) -> std::io::Result<PathBuf> {
    write_private(config_dir, PORT_FILE_NAME, &format!("{port}\n"))
}

/// Remember where this launch's control files went, so a clean exit can take them back.
pub fn remember_written(config_dir: &Path, port: u16) {
    let _ = WRITTEN.set((config_dir.to_path_buf(), port));
}

/// B418 (6): delete this launch's token file (only while it still holds `token`), and the port
/// file if it still names this port. A token file holding another token belongs to an instance
/// that took the port since (a restart), and then neither file is touched. Missing files are not an
/// error, so running it twice is harmless (restart paths run it before `restart()` and on Exit).
pub fn remove_control_files(config_dir: &Path, port: u16, token: &str) {
    let token_file = config_dir.join(token_file_name(port));
    match std::fs::read_to_string(&token_file) {
        Ok(held) if held.trim() != token => return,
        Ok(_) => {
            let _ = std::fs::remove_file(&token_file);
        }
        Err(_) => {}
    }
    let port_file = config_dir.join(PORT_FILE_NAME);
    let names_us = std::fs::read_to_string(&port_file)
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok())
        == Some(port);
    if names_us {
        let _ = std::fs::remove_file(&port_file);
    }
}

/// The exit hook: remove what [`remember_written`] recorded. A launch that never bound does nothing.
/// Called on `RunEvent::Exit`, by the updater before its installer exits the process, and before
/// every `restart()` (on the main thread tauri restarts without an Exit event).
pub fn remove_written_files() {
    if let (Some((dir, port)), Some(token)) = (WRITTEN.get(), token()) {
        remove_control_files(dir, *port, token);
        log::info!("control token + port files for port {port} removed at exit");
    }
}

/// Restart the app with this launch's control files removed first (B418 review: `restart()` on the
/// main thread skips `RunEvent::Exit`).
pub fn restart_app<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> ! {
    before_exit(app);
    app.restart()
}

/// What an exit that skips the window's close request does first: the control files go, and (B827,
/// B840: the two Windows updates too) the window's frame is saved for the next start.
pub fn before_exit<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    remove_written_files();
    crate::window_state::save_main(app);
}

/// One owner-only file, created fresh. On Windows it is created under its own descriptor, in one step
/// like the mode on Unix (B478 (c)). A failed ACL is logged and the file is still written: the app
/// needs it more than it needs the hardening.
pub(crate) fn write_private(config_dir: &Path, name: &str, contents: &str) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(config_dir)?;
    let path = config_dir.join(name);
    // Remove first: `create` on an existing file keeps ITS mode, so a file that was once 0644
    // would stay 0644 forever.
    let _ = std::fs::remove_file(&path);
    // B273: created 0600 in one step on Unix, so there is no moment when the file is readable by
    // others (write-then-chmod left one). `create_new` refuses a file (or symlink) planted between
    // the remove and the open.
    #[cfg(unix)]
    let mut file = {
        use std::os::unix::fs::OpenOptionsExt;
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true).mode(0o600);
        opts.open(&path)?
    };
    #[cfg(windows)]
    let mut file = owner_acl::create_new_private(&path)?;
    std::io::Write::write_all(&mut file, contents.as_bytes())?;
    Ok(path)
}

/// Remember this process's token. The first call wins (argv and the bind happen once).
pub fn set_token(token: String) {
    let _ = TOKEN.set(token);
}

/// This process's token, once the hook server has bound. `None` before that.
pub fn token() -> Option<&'static str> {
    TOKEN.get().map(String::as_str)
}

/// Does the presented header value authenticate against `expected`?
///
/// Fail-closed on every degenerate input: an empty expected token (the server never generated one)
/// authenticates NOTHING, so a failed token-file write refuses callers instead of opening the door.
pub fn token_matches(expected: &str, presented: Option<&str>) -> bool {
    if expected.is_empty() {
        return false;
    }
    let Some(raw) = presented else { return false };
    let value = raw.trim();
    let value = value.strip_prefix("Bearer ").unwrap_or(value).trim();
    if value.len() != expected.len() {
        return false;
    }
    // Constant-time-ish: compare every byte, never short-circuit on the first mismatch.
    value
        .as_bytes()
        .iter()
        .zip(expected.as_bytes())
        .fold(0u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

/// Case-insensitive header lookup over the pairs a request carries.
pub fn header_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

/// Did this request come from a web page? `Origin` / `Referer` are set by browsers and by nothing
/// we ship, so their presence alone is the refusal. B476: a page can send a GET with neither
/// (`referrerPolicy: "no-referrer"`), but it cannot drop `Sec-Fetch-Site`. Not `Sec-Fetch-Mode`:
/// Node's fetch sends that one on every request, and our own e2e clients and tools use it.
pub fn is_browser_origin(headers: &[(String, String)]) -> bool {
    headers.iter().any(|(k, v)| {
        ["Origin", "Referer", "Sec-Fetch-Site"]
            .iter()
            .any(|name| k.eq_ignore_ascii_case(name))
            && !v.trim().is_empty()
    })
}

/// The token the request presents, from either accepted header.
pub fn presented_token(headers: &[(String, String)]) -> Option<&str> {
    header_value(headers, TOKEN_HEADER).or_else(|| header_value(headers, "Authorization"))
}

/// `true` when this request may run a mutating verb on the control surfaces.
pub fn authorized(headers: &[(String, String)]) -> bool {
    if is_browser_origin(headers) {
        return false;
    }
    token_matches(token().unwrap_or(""), presented_token(headers))
}

/// The refusal body, so every surface refuses in the same words.
pub fn refusal_json(port: u16) -> String {
    serde_json::json!({
        "error": "UNAUTHORIZED",
        "hint": format!(
            "this verb needs the per-launch token: send it as `{TOKEN_HEADER}: <token>`. \
             The running launcher wrote it, owner-only, to `{}` under its app config dir. \
             Requests carrying an Origin or Referer header (i.e. from a web page) are refused \
             whatever they present.",
            token_file_name(port)
        ),
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn token_is_256_bits_of_hex_and_never_repeats() {
        let a = generate_token();
        let b = generate_token();
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn the_right_token_authenticates_in_either_header_form() {
        let t = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        assert!(token_matches(t, Some(t)));
        assert!(token_matches(t, Some(&format!("Bearer {t}"))));
        assert!(token_matches(t, Some(&format!("  {t}  "))));
    }

    #[test]
    fn a_wrong_absent_or_truncated_token_does_not() {
        let t = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let mut wrong = t.to_string();
        wrong.replace_range(0..1, "f");
        assert!(!token_matches(t, Some(&wrong)));
        assert!(!token_matches(t, Some(&t[..10])));
        assert!(!token_matches(t, Some("")));
        assert!(!token_matches(t, None));
    }

    /// The planted positive for the fail-closed rule: a server that never produced a token must
    /// authenticate nobody — including a caller who guesses the empty string.
    #[test]
    fn no_server_token_means_nobody_is_authorized() {
        assert!(!token_matches("", None));
        assert!(!token_matches("", Some("")));
        assert!(!token_matches("", Some("anything")));
    }

    #[test]
    fn a_browser_request_is_refused_by_origin_or_referer() {
        assert!(is_browser_origin(&h(&[("Origin", "http://evil.example")])));
        assert!(is_browser_origin(&h(&[("origin", "null")])));
        assert!(is_browser_origin(&h(&[("Sec-Fetch-Site", "cross-site")])));
        // B476 review: what Node's fetch sends is not a browser
        assert!(!is_browser_origin(&h(&[
            ("sec-fetch-mode", "cors"),
            ("user-agent", "node")
        ])));
        assert!(is_browser_origin(&h(&[("Referer", "http://evil.example/p")])));
        assert!(is_browser_origin(&h(&[
            ("Content-Type", "application/json"),
            ("REFERER", "https://a.b/")
        ])));
    }

    #[test]
    fn our_own_clients_carry_no_origin() {
        assert!(!is_browser_origin(&h(&[
            ("Host", "127.0.0.1:1436"),
            ("Content-Type", "application/json"),
            (TOKEN_HEADER, "abc"),
        ])));
        assert!(!is_browser_origin(&h(&[("Origin", "   ")])));
    }

    #[test]
    fn origin_beats_a_valid_token() {
        let t = generate_token();
        set_token(t.clone());
        let good = h(&[(TOKEN_HEADER, t.as_str())]);
        assert!(authorized(&good));
        let mut with_origin = good.clone();
        with_origin.push(("Origin".into(), "http://evil.example".into()));
        assert!(!authorized(&with_origin));
        assert!(!authorized(&h(&[(TOKEN_HEADER, "not-the-token")])));
    }

    #[test]
    fn the_token_file_is_owner_only_and_per_port() {
        let dir = std::env::temp_dir().join(format!("lc-token-test-{}", uuid::Uuid::new_v4()));
        let token = generate_token();
        let p = write_token_file(&dir, 1436, &token).expect("write");
        assert_eq!(p.file_name().unwrap(), "control-token-1436");
        assert_eq!(std::fs::read_to_string(&p).unwrap().trim(), token);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "the token file must not be readable by anyone else");
        }
        #[cfg(windows)]
        assert!(
            owner_acl::is_owner_only(&p),
            "the token file must not be readable by anyone else"
        );
        // A second instance on the next port gets its own file; the first one is untouched.
        let other = write_token_file(&dir, 1437, &generate_token()).expect("write");
        assert_ne!(p, other);
        assert_eq!(std::fs::read_to_string(&p).unwrap().trim(), token);
        // B273: created in one step (create_new + mode); a restart on the same port still replaces it.
        let again = generate_token();
        write_token_file(&dir, 1436, &again).expect("rewrite");
        assert_eq!(std::fs::read_to_string(&p).unwrap().trim(), again);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn scratch() -> PathBuf {
        std::env::temp_dir().join(format!("lc-token-test-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn b418_the_active_port_is_written_owner_only_next_to_the_token() {
        let dir = scratch();
        let p = write_port_file(&dir, 1438).expect("write");
        assert_eq!(p, dir.join(PORT_FILE_NAME));
        assert_eq!(std::fs::read_to_string(&p).unwrap().trim(), "1438");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        #[cfg(windows)]
        assert!(owner_acl::is_owner_only(&p));
        // A later instance names its own port (last bind wins).
        write_port_file(&dir, 1439).expect("rewrite");
        assert_eq!(std::fs::read_to_string(&p).unwrap().trim(), "1439");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn b418_a_clean_exit_deletes_its_token_and_its_port_but_not_another_instances() {
        let dir = scratch();
        let token = generate_token();
        let mine = write_token_file(&dir, 1436, &token).unwrap();
        let theirs = write_token_file(&dir, 1437, &generate_token()).unwrap();
        let port = write_port_file(&dir, 1436).unwrap();
        remove_control_files(&dir, 1436, &token);
        assert!(!mine.exists(), "this launch's token file is gone");
        assert!(!port.exists(), "the port file named this launch, so it is gone");
        assert!(theirs.exists(), "another instance's token stays");

        // The port file names the OTHER instance (it bound later): it stays.
        let mine = write_token_file(&dir, 1436, &token).unwrap();
        let port = write_port_file(&dir, 1437).unwrap();
        remove_control_files(&dir, 1436, &token);
        assert!(!mine.exists());
        assert!(port.exists(), "the port file is the other instance's");
        assert_eq!(std::fs::read_to_string(&port).unwrap().trim(), "1437");

        // Nothing there: no panic, nothing to do.
        remove_control_files(&dir.join("absent"), 1436, &token);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn b418_the_cleanup_is_idempotent_and_spares_a_restarted_instances_token() {
        // Review: a restart runs the cleanup before `restart()` and again on Exit when the restart
        // goes through the event loop; the new process may already have written ITS token on the
        // same port by then.
        let dir = scratch();
        let old = generate_token();
        write_token_file(&dir, 1436, &old).unwrap();
        write_port_file(&dir, 1436).unwrap();
        remove_control_files(&dir, 1436, &old);
        remove_control_files(&dir, 1436, &old);
        assert!(!dir.join(token_file_name(1436)).exists());
        // The restarted instance writes its own files; a late second run of the old cleanup sees a
        // token that is not its own and leaves both files alone.
        let new = generate_token();
        let new_file = write_token_file(&dir, 1436, &new).unwrap();
        let new_port = write_port_file(&dir, 1436).unwrap();
        remove_control_files(&dir, 1436, &old);
        assert_eq!(std::fs::read_to_string(&new_file).unwrap().trim(), new);
        assert!(new_port.exists(), "the restarted instance's port file stays");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
