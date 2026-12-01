// T320 Phase 2 + Phase 5: Auth check + onboarding (Q6 = B first-launch modal).
//
// auth_check: asks `claude auth status` (R04), falling back to `claude --version` on an older CLI.
// The login PTY that stood here (auth_login_pty) is gone (R04): its view could not take input.

use std::process::Stdio;

#[derive(Debug, serde::Serialize)]
pub struct AuthStatus {
    pub authenticated: bool,
    pub error: Option<String>,
}

/// R04 (pre-release review 2026-09-29): `claude --version` prints "X.Y.Z (Claude Code)" whether or not
/// anyone is signed in, so a fresh install that was never logged in passed this check and every
/// session then sat on Claude Code's own sign-in screen with nothing said. `claude auth status`
/// answers the question itself (MEASURED on 2.1.284: JSON with `"loggedIn": true|false`). An older
/// Claude Code without that command falls back to the version probe, so a signed-in user is never
/// stopped by a check the installed version cannot answer.
#[tauri::command]
pub async fn auth_check() -> Result<AuthStatus, String> {
    let claude_path = crate::resolve_claude_path()?;
    if let Some(status) = auth_status_probe(&claude_path).await {
        return Ok(status);
    }
    version_probe(&claude_path).await
}

fn hidden(cmd: &mut tokio::process::Command) {
    // Hidden console (T254 iter 8 fix preserved)
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// `None` when this Claude Code cannot say (no `auth status`, no JSON): the caller falls back.
async fn auth_status_probe(claude_path: &std::path::Path) -> Option<AuthStatus> {
    let mut cmd = tokio::process::Command::new(claude_path);
    cmd.args(["auth", "status"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    hidden(&mut cmd);
    let output = tokio::time::timeout(std::time::Duration::from_secs(20), cmd.output())
        .await
        .ok()?
        .ok()?;
    let verdict = parse_auth_status(&String::from_utf8_lossy(&output.stdout))?;
    if verdict {
        log::info!("auth_check OK (claude auth status: logged in)");
        Some(AuthStatus {
            authenticated: true,
            error: None,
        })
    } else {
        log::warn!("auth_check: claude auth status says not logged in");
        Some(AuthStatus {
            authenticated: false,
            error: Some("Claude Code is installed but not signed in.".into()),
        })
    }
}

/// The `loggedIn` field of `claude auth status`'s JSON, if the output is that JSON.
pub(crate) fn parse_auth_status(stdout: &str) -> Option<bool> {
    let start = stdout.find('{')?;
    let v: serde_json::Value = serde_json::from_str(stdout[start..].trim()).ok()?;
    v.get("loggedIn")?.as_bool()
}

async fn version_probe(claude_path: &std::path::Path) -> Result<AuthStatus, String> {
    let mut cmd = tokio::process::Command::new(claude_path);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    hidden(&mut cmd);

    let output = cmd.output().await.map_err(|e| format!("auth_check spawn: {e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    // The binary runs; whether it is signed in, this version cannot tell us.
    if output.status.success() && stdout.contains("Claude Code") {
        log::info!("auth_check OK (version probe only): {}", stdout.trim());
        Ok(AuthStatus {
            authenticated: true,
            error: None,
        })
    } else {
        let err_msg = if !stderr.is_empty() {
            stderr.to_string()
        } else {
            stdout.to_string()
        };
        log::warn!("auth_check failed: {}", err_msg.trim());
        Ok(AuthStatus {
            authenticated: false,
            error: Some(err_msg.lines().next().unwrap_or("unknown auth error").to_string()),
        })
    }
}

#[cfg(test)]
mod auth_status_tests {
    use super::parse_auth_status;

    #[test]
    fn reads_logged_in_from_the_measured_json() {
        // shape measured on Claude Code 2.1.284 (fields trimmed)
        let out = "{\n  \"loggedIn\": true,\n  \"authMethod\": \"claude.ai\",\n  \"apiProvider\": \"firstParty\"\n}\n";
        assert_eq!(parse_auth_status(out), Some(true));
        assert_eq!(parse_auth_status(&out.replace("true", "false")), Some(false));
    }

    #[test]
    fn an_answer_that_is_not_that_json_means_ask_the_old_way() {
        assert_eq!(parse_auth_status("error: unknown command 'auth'"), None);
        assert_eq!(parse_auth_status("{\"other\": 1}"), None);
    }
}

/// B381: the signed-in account's id from a `~/.claude.json` text (`oauthAccount.accountUuid`). Pure.
pub(crate) fn account_uuid_from_json(raw: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(raw).ok()?;
    v.get("oauthAccount")?
        .get("accountUuid")?
        .as_str()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// B381: the signed-in account's id, read again only when `~/.claude.json` changed (it is ~1 MB and
/// the usage poll asks every minute).
pub(crate) fn account_uuid() -> Option<String> {
    type Cached = Option<(std::time::SystemTime, Option<String>)>;
    static CACHE: std::sync::Mutex<Cached> = std::sync::Mutex::new(None);
    let path = dirs::home_dir()?.join(".claude.json");
    let mtime = std::fs::metadata(&path).and_then(|m| m.modified()).ok()?;
    if let Ok(guard) = CACHE.lock() {
        if let Some((at, id)) = guard.as_ref() {
            if *at == mtime {
                return id.clone();
            }
        }
    }
    let id = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| account_uuid_from_json(&raw));
    if let Ok(mut guard) = CACHE.lock() {
        *guard = Some((mtime, id.clone()));
    }
    id
}

/// s792 — the real signed-in account, read from `~/.claude.json → oauthAccount`.
///
/// The app bar used to render a HARDCODED name and plan badge (`AppBar.tsx:270-273`), so
/// every build of this launcher claimed to be one specific person on one specific plan. That is a
/// lying label in the most literal sense, and it also made the binary non-portable: an OSS user
/// would see someone else's name in their own window.
///
/// The data was never missing — the audit noted that `~/.claude.json` carries a full `oauthAccount`
/// object that nothing reads, while `auth_check` infers "signed in" from a `--version` substring.
/// Returning `None` (rather than a placeholder) is deliberate: the UI renders nothing when the
/// account is unknown, because an invented identity is worse than an absent one.
#[derive(serde::Serialize)]
pub struct ClaudeAccount {
    pub display_name: Option<String>,
    pub email: Option<String>,
    /// Human label derived from the rate-limit tier (e.g. "Max 20×"), None when unrecognised.
    pub plan: Option<String>,
    /// Initials for the avatar chip, derived from the display name / email — never hardcoded.
    pub initials: Option<String>,
    /// B553: the plan's own name as Claude Code prints it in its welcome banner ("Claude Ultra"),
    /// `oauthAccount.planDisplayName`; None when the file has none.
    pub plan_name: Option<String>,
}

fn plan_label(tier: &str) -> Option<String> {
    // Mapped, not guessed: an unknown tier yields None so the chip stays empty instead of
    // asserting a plan the user may not be on.
    let t = tier.to_ascii_lowercase();
    if t.contains("max_20x") {
        Some("Max 20×".to_string())
    } else if t.contains("max_5x") {
        Some("Max 5×".to_string())
    } else if t.contains("pro") {
        Some("Pro".to_string())
    } else if t.contains("team") {
        Some("Team".to_string())
    } else if t.contains("enterprise") {
        Some("Enterprise".to_string())
    } else {
        None
    }
}

fn initials_from(display: Option<&str>, email: Option<&str>) -> Option<String> {
    let src = display.filter(|s| !s.trim().is_empty()).or(email)?;
    let cleaned = src.split('@').next().unwrap_or(src);
    let parts: Vec<&str> = cleaned
        .split(|c: char| c.is_whitespace() || c == '.' || c == '_' || c == '-')
        .filter(|p| !p.is_empty())
        .collect();
    let letters: String = match parts.len() {
        0 => return None,
        1 => parts[0].chars().take(2).collect(),
        _ => parts.iter().take(2).filter_map(|p| p.chars().next()).collect(),
    };
    if letters.is_empty() {
        None
    } else {
        Some(letters.to_uppercase())
    }
}

#[tauri::command(async)]
pub fn claude_account() -> Option<ClaudeAccount> {
    let home = dirs::home_dir()?;
    let raw = std::fs::read_to_string(home.join(".claude.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let oa = v.get("oauthAccount")?;
    let s = |k: &str| -> Option<String> {
        oa.get(k)
            .and_then(|x| x.as_str())
            .map(|x| x.trim().to_string())
            .filter(|x| !x.is_empty())
    };
    let display_name = s("displayName");
    let email = s("emailAddress");
    let plan = s("organizationRateLimitTier").and_then(|t| plan_label(&t));
    let initials = initials_from(display_name.as_deref(), email.as_deref());
    Some(ClaudeAccount {
        display_name,
        email,
        plan,
        initials,
        plan_name: s("planDisplayName"),
    })
}

// ---------------------------------------------------------------------------------------------
// B206 (owner 2026-10-15: "an option in the UI ... and it goes through Claude Code's commands";
// then "no signing out, only signing in"): Sign in to another account = Claude Code's own
// `claude auth login`. The launcher holds no token: the new login replaces the old one in Claude
// Code's store, and running sessions move to it at their next refresh.
// ---------------------------------------------------------------------------------------------

/// The event that carries the sign-in page's address, for when the browser did not open.
pub const SIGN_IN_URL_EVENT: &str = "account-sign-in-url";
/// A browser sign-in a person is doing; past this the command gives up (and kills the login).
const SIGN_IN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15 * 60);

/// The one sign-in in flight, as the way to cancel it.
static SIGN_IN_CANCEL: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>> =
    std::sync::Mutex::new(None);

/// The first `https://` address in a line of `claude auth login`'s output. Pure.
pub(crate) fn sign_in_url(line: &str) -> Option<String> {
    let at = line.find("https://")?;
    let url: String = line[at..]
        .chars()
        .take_while(|c| !c.is_whitespace() && !matches!(c, '"' | '\'' | '<' | '>' | ')'))
        .collect();
    (url.len() > "https://".len()).then_some(url)
}

#[tauri::command]
pub async fn account_sign_in(app: tauri::AppHandle) -> Result<Option<ClaudeAccount>, String> {
    use tauri::Emitter;
    use tokio::io::{AsyncBufReadExt, BufReader};

    let (tx, rx) = tokio::sync::oneshot::channel();
    {
        let mut slot = SIGN_IN_CANCEL.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            return Err("A sign-in is already open - finish it in the browser or cancel it.".into());
        }
        *slot = Some(tx);
    }
    let clear = || *SIGN_IN_CANCEL.lock().unwrap_or_else(|e| e.into_inner()) = None;

    let claude_path = crate::resolve_claude_path().inspect_err(|_| clear())?;
    let mut cmd = tokio::process::Command::new(claude_path);
    cmd.args(["auth", "login", "--claudeai"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    hidden(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| {
        clear();
        format!("could not start `claude auth login`: {e}")
    })?;
    log::info!("account_sign_in: `claude auth login` started");

    // Both streams: the address goes to the UI, the last lines are kept for an error.
    let tail = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let mut readers = Vec::new();
    for stream in [
        child
            .stdout
            .take()
            .map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
        child
            .stderr
            .take()
            .map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
    ]
    .into_iter()
    .flatten()
    {
        let (app, tail) = (app.clone(), tail.clone());
        readers.push(tokio::spawn(async move {
            let mut lines = BufReader::new(stream).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Some(url) = sign_in_url(&line) {
                    let _ = app.emit(SIGN_IN_URL_EVENT, url);
                }
                let mut t = tail.lock().unwrap_or_else(|e| e.into_inner());
                t.push(line);
                let n = t.len();
                if n > 8 {
                    t.drain(..n - 8);
                }
            }
        }));
    }

    let outcome = tokio::select! {
        status = child.wait() => Some(status),
        _ = rx => None,
        _ = tokio::time::sleep(SIGN_IN_TIMEOUT) => {
            clear();
            return Err("The sign-in was not finished within 15 minutes; nothing changed.".into());
        }
    };
    clear();
    for r in readers {
        let _ = r.await;
    }
    let Some(status) = outcome else {
        log::info!("account_sign_in: cancelled");
        return Err("Sign-in cancelled; the account is unchanged.".into());
    };
    let status = status.map_err(|e| format!("`claude auth login` did not finish: {e}"))?;
    if !status.success() {
        let tail = tail.lock().unwrap_or_else(|e| e.into_inner()).join("\n");
        log::warn!("account_sign_in: `claude auth login` exited {status}: {tail}");
        return Err(format!(
            "Claude Code's sign-in did not succeed ({status}).\n{tail}"
        ));
    }
    // The meters must show the new account now, not the old one's cached reading (60 s).
    if let Some(cache) = crate::quota::usage_cache_path() {
        let _ = std::fs::remove_file(cache);
    }
    let account = claude_account();
    log::info!(
        "account_sign_in: signed in ({})",
        account
            .as_ref()
            .and_then(|a| a.plan.clone())
            .unwrap_or_else(|| "plan unknown".into())
    );
    Ok(account)
}

/// Cancel the sign-in in flight (its `claude auth login` is killed); nothing changes.
#[tauri::command]
pub async fn account_sign_in_cancel() -> bool {
    match SIGN_IN_CANCEL.lock().unwrap_or_else(|e| e.into_inner()).take() {
        Some(tx) => tx.send(()).is_ok(),
        None => false,
    }
}

#[cfg(test)]
mod sign_in_tests {
    use super::*;

    #[test]
    fn b206_the_sign_in_address_is_taken_from_the_output_line() {
        assert_eq!(
            sign_in_url("If the browser didn't open, visit: https://claude.ai/oauth/authorize?code=true&x=1")
                .as_deref(),
            Some("https://claude.ai/oauth/authorize?code=true&x=1")
        );
        assert_eq!(
            sign_in_url("Open (https://example.com/a) now").as_deref(),
            Some("https://example.com/a")
        );
        assert_eq!(sign_in_url("Opening browser to sign in…"), None);
        assert_eq!(sign_in_url("https://"), None);
    }
}

#[cfg(test)]
mod account_tests {
    use super::*;

    /// B381: the account id the gauge compares across polls.
    #[test]
    fn the_account_id_comes_from_oauth_account() {
        assert_eq!(
            account_uuid_from_json(
                r#"{"oauthAccount":{"accountUuid":" 1b2c-mock ","emailAddress":"a@example.com"}}"#
            )
            .as_deref(),
            Some("1b2c-mock")
        );
        assert_eq!(
            account_uuid_from_json(r#"{"oauthAccount":{"emailAddress":"a@example.com"}}"#),
            None
        );
        assert_eq!(
            account_uuid_from_json(r#"{"oauthAccount":{"accountUuid":""}}"#),
            None
        );
        assert_eq!(account_uuid_from_json("not json"), None);
    }

    #[test]
    fn plan_labels_map_known_tiers_and_refuse_unknown_ones() {
        assert_eq!(plan_label("default_claude_max_20x").as_deref(), Some("Max 20×"));
        assert_eq!(plan_label("default_claude_max_5x").as_deref(), Some("Max 5×"));
        assert_eq!(plan_label("claude_pro").as_deref(), Some("Pro"));
        // The load-bearing case: an unrecognised tier must NOT be labelled, or the chip goes back
        // to asserting a plan nobody verified.
        assert_eq!(plan_label("some_future_tier"), None);
        assert_eq!(plan_label(""), None);
    }

    #[test]
    fn initials_come_from_the_account_never_from_a_constant() {
        assert_eq!(initials_from(Some("Zoë Müller"), None).as_deref(), Some("ZM"));
        assert_eq!(initials_from(Some("Zoë"), None).as_deref(), Some("ZO"));
        assert_eq!(
            initials_from(None, Some("ada.lovelace@example.com")).as_deref(),
            Some("AL")
        );
        assert_eq!(
            initials_from(Some("   "), Some("bob@example.com")).as_deref(),
            Some("BO")
        );
        assert_eq!(initials_from(None, None), None);
    }
}
