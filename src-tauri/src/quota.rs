//! The launcher's OWN usage reader: Claude Code's usage API, with Claude Code's credentials. It
//! needs no configuration (s835: the harness state file it once read existed on one machine).
//!
//! T1749: the Anthropic OAuth usage endpoint with the access token of CC's own session (the same
//! account and windows, no metered spend), so the 5h / 7d gauges work for a session in a terminal
//! too. Through `curl` (macOS, Windows 10+): this crate has no HTTP / TLS stack worth adding for one
//! GET. The token extraction, payload parse and cache arithmetic are pure functions with tests.
/// The subscription usage endpoint, read with Claude Code's own credentials.
pub(crate) const USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";

/// Cache lifetime. 60 s, the same as the statusline's — the windows move in hours, and a gauge that
/// re-fetched per render would hammer the endpoint from every visible window.
pub(crate) const USAGE_CACHE_TTL_SECS: i64 = 60;

/// Where the cached payload lives. Outside the repo (state, not source) and outside `~/.claude`,
/// which belongs to Claude Code.
pub(crate) fn usage_cache_path() -> Option<std::path::PathBuf> {
    crate::app_identity::state_dir().map(|d| d.join("quota-cache.json"))
}

/// What the gauge gets. `available: false` ALWAYS carries a reason, and never zeros: "we could not
/// ask" and "you have used nothing" are different sentences and the UI prints them differently.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct UsageQuota {
    pub available: bool,
    /// Why it is unavailable, phrased for a tooltip. None when available.
    pub reason: Option<String>,
    pub five_hour_pct: Option<f64>,
    /// ISO-8601 instant the 5-hour window resets, verbatim from the API.
    pub five_hour_resets_at: Option<String>,
    pub seven_day_pct: Option<f64>,
    pub seven_day_resets_at: Option<String>,
    /// Age of the figures in seconds (0 on a fresh fetch). The tooltip names it.
    pub age_seconds: Option<i64>,
    /// L12 point 7: a CACHED reading the latest fetch failed to refresh (the endpoint answered 429);
    /// it was once shown as fresh. `stale: true` always comes with `reason`, and the bar prints the age.
    #[serde(default)]
    pub stale: bool,
    /// B381: the signed-in account (`~/.claude.json` oauthAccount.accountUuid) when this answer was
    /// given, so the gauge notices an account switch. None = not known.
    #[serde(default)]
    pub account_id: Option<String>,
    /// I0037: the user has not turned the request on (the one place that says so; no token read).
    #[serde(default)]
    pub off: bool,
}

impl UsageQuota {
    fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            available: false,
            reason: Some(reason.into()),
            ..Default::default()
        }
    }
}

/// The OAuth access token from Claude Code's credentials JSON
/// (`{"claudeAiOauth":{"accessToken":"..."}}`, MEASURED identical in the file and the Keychain).
pub(crate) fn extract_access_token(raw: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(raw).ok()?;
    let token = value.get("claudeAiOauth")?.get("accessToken")?.as_str()?;
    if token.trim().is_empty() {
        return None;
    }
    Some(token.to_string())
}

/// The credentials as `statusline.py` reads them: the file, then on macOS (CC 2.1.270 keeps them in
/// the Keychain and the FILE DOES NOT EXIST, MEASURED) the Keychain item.
pub(crate) fn load_access_token() -> Option<String> {
    if let Some(home) = dirs::home_dir() {
        let path = home.join(".claude").join(".credentials.json");
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Some(token) = extract_access_token(&raw) {
                return Some(token);
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("security")
            .args(["find-generic-password", "-s", "Claude Code-credentials", "-w"])
            .output()
            .ok()?;
        if out.status.success() {
            let raw = String::from_utf8_lossy(&out.stdout);
            return extract_access_token(raw.trim());
        }
    }
    None
}

/// Parse the endpoint's payload. Every field is optional: a window the API did not report renders
/// `?` on its own, never 0 and never the other window's number.
pub(crate) fn parse_usage_payload(body: &str) -> Option<UsageQuota> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    let five = value.get("five_hour");
    let seven = value.get("seven_day");
    if five.is_none() && seven.is_none() {
        return None;
    }
    let pct = |v: Option<&serde_json::Value>| v.and_then(|w| w.get("utilization")).and_then(|u| u.as_f64());
    let at = |v: Option<&serde_json::Value>| {
        v.and_then(|w| w.get("resets_at"))
            .and_then(|r| r.as_str())
            .map(|s| s.to_string())
    };
    Some(UsageQuota {
        available: true,
        reason: None,
        five_hour_pct: pct(five),
        five_hour_resets_at: at(five),
        seven_day_pct: pct(seven),
        seven_day_resets_at: at(seven),
        age_seconds: Some(0),
        stale: false,
        account_id: None,
        off: false,
    })
}

/// May a cached payload of this age be served without a refetch?
pub(crate) fn cache_is_fresh(age_seconds: i64, ttl: i64) -> bool {
    (0..ttl).contains(&age_seconds)
}

/// L12 point 7: a cached payload served because the REFRESH failed - the figures stay, marked.
pub(crate) fn mark_stale(mut cached: UsageQuota, reason: &str) -> UsageQuota {
    cached.stale = true;
    cached.reason = Some(format!("the last refresh failed ({reason})"));
    cached
}

fn read_cache(path: &std::path::Path) -> Option<UsageQuota> {
    let raw = std::fs::read_to_string(path).ok()?;
    let mut cached: UsageQuota = serde_json::from_str(&raw).ok()?;
    let age = std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.elapsed().ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    cached.age_seconds = Some(age);
    Some(cached)
}

fn write_cache(path: &std::path::Path, quota: &UsageQuota) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(body) = serde_json::to_string(quota) {
        let _ = std::fs::write(path, body);
    }
}

/// One request at a time, process-wide (three windows focusing = one request). T1857: a bool cleared
/// only at the END of a fetch stuck for good when one never returned, and every later call got the
/// old cache silently. Now it holds the start second (0 = free), a guard releases it even on a
/// panic, and one older than `USAGE_LATCH_ABANDON_SECS` counts as abandoned.
static USAGE_IN_FLIGHT_SINCE: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

/// A fetch runs at most `--max-time 8`; one still "in flight" after this long is gone.
pub(crate) const USAGE_LATCH_ABANDON_SECS: i64 = 30;

/// May a new fetch start, given when the current one (if any) started? `since == 0` = none.
pub(crate) fn latch_is_free(since: i64, now: i64) -> bool {
    since == 0 || now - since >= USAGE_LATCH_ABANDON_SECS
}

struct LatchGuard;
impl Drop for LatchGuard {
    fn drop(&mut self) {
        USAGE_IN_FLIGHT_SINCE.store(0, std::sync::atomic::Ordering::SeqCst);
    }
}

/// B379: the endpoint lets roughly one request per 2 min through. The poller asked every 60 s, a
/// 429's first retry also came 60 s later and a good reading reset it, so every other request was
/// refused all afternoon and the backoff never grew. Now each 429 doubles the shortest gap between
/// two requests (60 s -> 2 -> 4 -> 8 -> 10 min at most), the gap holds until no 429 has come for
/// `USAGE_RATE_DECAY_SECS`, and inside the gap the cache is served without asking. It lives here, not
/// in the poller, so every window shares it.
pub(crate) const USAGE_RATE_MAX_GAP_SECS: i64 = 600;
pub(crate) const USAGE_RATE_DECAY_SECS: i64 = 1800;

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(crate) struct UsageRate {
    /// The gap the last 429 set (0 = never refused).
    pub gap: i64,
    pub last_429: i64,
    pub last_attempt: i64,
}

impl UsageRate {
    /// The shortest gap between two requests right now: the cache TTL, or the 429's gap while it holds.
    pub(crate) fn gap_now(&self, now: i64) -> i64 {
        if self.last_429 == 0 || now - self.last_429 >= USAGE_RATE_DECAY_SECS {
            USAGE_CACHE_TTL_SECS
        } else {
            self.gap.max(USAGE_CACHE_TTL_SECS)
        }
    }
    pub(crate) fn may_fetch(&self, now: i64) -> bool {
        self.last_attempt == 0 || now - self.last_attempt >= self.gap_now(now)
    }
    /// After a request: `refused` = the endpoint answered 429.
    pub(crate) fn after(self, now: i64, refused: bool) -> Self {
        if refused {
            Self {
                gap: (self.gap_now(now) * 2).min(USAGE_RATE_MAX_GAP_SECS),
                last_429: now,
                last_attempt: now,
            }
        } else {
            Self {
                last_attempt: now,
                ..self
            }
        }
    }
}

static USAGE_RATE: std::sync::Mutex<UsageRate> = std::sync::Mutex::new(UsageRate {
    gap: 0,
    last_429: 0,
    last_attempt: 0,
});
/// Why the last request failed, so a cached reading served inside the gap still says it is stale.
static USAGE_LAST_FAILURE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// T1857: the class of a failed refresh, for the log (one line per class, rate-limited) and the badge.
pub(crate) fn failure_class(reason: &str) -> &'static str {
    if reason.contains("answered 429") {
        "http-429"
    } else if reason.contains("401/403") {
        "signed-out"
    } else if reason.contains("answered ") {
        "http-other"
    } else if reason.contains("could not run curl") {
        "no-curl"
    } else if reason.contains("request failed") {
        "network"
    } else if reason.contains("credentials") {
        "no-credentials"
    } else if reason.contains("payload") {
        "bad-payload"
    } else {
        "other"
    }
}

/// How often the same failure class may reach the log.
pub(crate) const FAILURE_LOG_EVERY_SECS: i64 = 600;

/// Log this failure now? Once per class per `FAILURE_LOG_EVERY_SECS`; the first one always.
pub(crate) fn should_log_failure(last_logged: Option<i64>, now: i64) -> bool {
    last_logged.map_or(true, |t| now - t >= FAILURE_LOG_EVERY_SECS)
}

static FAILURE_LOGGED: std::sync::Mutex<Vec<(&'static str, i64)>> = std::sync::Mutex::new(Vec::new());

fn log_failure(reason: &str) {
    let class = failure_class(reason);
    let now = chrono::Utc::now().timestamp();
    let Ok(mut seen) = FAILURE_LOGGED.lock() else {
        return;
    };
    let last = seen.iter().find(|(c, _)| *c == class).map(|(_, t)| *t);
    if should_log_failure(last, now) {
        log::warn!(
            "usage refresh failed [{class}]: {reason} (a 429 doubles the gap between requests, at most 10 min)"
        );
        seen.retain(|(c, _)| *c != class);
        seen.push((class, now));
    }
}

fn log_recovery() {
    let Ok(mut seen) = FAILURE_LOGGED.lock() else {
        return;
    };
    if !seen.is_empty() {
        log::info!(
            "usage refresh recovered after: {}",
            seen.iter().map(|(c, _)| *c).collect::<Vec<_>>().join(", ")
        );
        seen.clear();
    }
}

/// B273 (audit 3): curl's argv, with NO secret in it - a command line is visible to `ps` and to
/// endpoint-security process logging. `--config -` makes curl read the Authorization header from
/// stdin ([`usage_curl_stdin`]).
pub(crate) fn usage_curl_args() -> Vec<String> {
    vec![
        // B696 (security review 27.11): -q first, so a ~/.curlrc (a proxy, an output file, extra
        // headers) never shapes the request that carries his token.
        "-q".into(),
        "-sS".into(),
        "--max-time".into(),
        "8".into(),
        "--config".into(),
        "-".into(),
        "-H".into(),
        format!("User-Agent: claude-launcher/{}", env!("CARGO_PKG_VERSION")),
        "-w".into(),
        "\n%{http_code}".into(),
        USAGE_URL.into(),
    ]
}

/// What curl reads on stdin: one config line carrying the bearer token. `None` for a token with a
/// control character (a newline would start another config line) or a quote / backslash (it could
/// close the quoted value); a real OAuth token has none of them.
pub(crate) fn usage_curl_stdin(token: &str) -> Option<String> {
    if token.is_empty() || token.chars().any(|c| c.is_control() || c == '"' || c == '\\') {
        return None;
    }
    Some(format!("header = \"Authorization: Bearer {token}\"\n"))
}

/// Fetch the usage payload with `curl`. Returns the raw body, or an error phrased for the tooltip.
fn fetch_usage(token: &str) -> Result<String, String> {
    use std::io::Write;
    if !crate::net_allow::allowed(USAGE_URL) {
        return Err(crate::net_allow::refusal(USAGE_URL));
    }
    let config = usage_curl_stdin(token)
        .ok_or_else(|| "the stored Claude Code token has an unexpected shape".to_string())?;
    let mut child = crate::silent_command("curl")
        .args(usage_curl_args())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("could not run curl: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        // Dropped at the end of this block, so curl sees EOF and goes on.
        let _ = stdin.write_all(config.as_bytes());
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("could not run curl: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "the usage request failed: {}",
            String::from_utf8_lossy(&out.stderr)
                .trim()
                .chars()
                .take(160)
                .collect::<String>()
        ));
    }
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let (body, code) = text.rsplit_once('\n').unwrap_or((text.as_str(), ""));
    match code.trim() {
        "200" => Ok(body.to_string()),
        "401" | "403" => Err("the signed-in Claude Code session was refused by the usage endpoint (401/403) — sign in again in a terminal".into()),
        other => Err(format!("the usage endpoint answered {other}")),
    }
}

/// B598 / MZ-4 (stranger test 2026-11-27): the request reads Claude Code's stored sign-in token, so
/// it runs only on the user's own switch (Settings > Interface > Usage figures from Anthropic, off by
/// default). Without it the gauge shows only the figures Claude Code itself reports in its status line.
pub(crate) const USAGE_REQUEST_OFF: &str =
    "the usage request is off (Settings > Interface > Usage figures from Anthropic); the gauge shows the figures Claude Code reports in its status line";

/// The answer when the caller did not opt in: no token read, no cache served, no request.
pub(crate) fn refused_without_opt_in(opt_in: Option<bool>) -> Option<UsageQuota> {
    (opt_in != Some(true)).then(|| UsageQuota {
        off: true,
        ..UsageQuota::unavailable(USAGE_REQUEST_OFF)
    })
}

/// The 5h / 7d figures from the usage endpoint, cached 60 s on disk. `async` + `spawn_blocking`: a
/// subprocess and the network must not run on the main thread (`command_threading` gate).
/// `opt_in` must be `true` (the user's switch); anything else answers unavailable before the
/// token is touched.
#[tauri::command]
pub async fn read_usage_quota(opt_in: Option<bool>) -> Result<UsageQuota, String> {
    if let Some(off) = refused_without_opt_in(opt_in) {
        return Ok(off);
    }
    tauri::async_runtime::spawn_blocking(|| {
        let account = crate::auth::account_uuid();
        let q = usage_quota_blocking(account.as_deref());
        UsageQuota {
            account_id: account,
            ..q
        }
    })
    .await
    .map_err(|e| format!("read_usage_quota task: {e}"))
}

/// The blocking half. Cache -> latch -> token -> fetch, each failure an `unavailable` with a reason.
/// B381 review (2026-10-27): a cached reading belongs to the account it was fetched for; after a
/// switch the old account's cache is not served as the new one's (with B379's gap that could last
/// up to 10 min). A cache from before the field existed (None) still counts.
pub(crate) fn cache_fits_account(cached: Option<&str>, account: Option<&str>) -> bool {
    match (cached, account) {
        (Some(c), Some(a)) => c == a,
        _ => true,
    }
}

pub(crate) fn usage_quota_blocking(account: Option<&str>) -> UsageQuota {
    use std::sync::atomic::Ordering;
    let cache_path = usage_cache_path();
    let cached = cache_path
        .as_deref()
        .and_then(read_cache)
        .filter(|c| cache_fits_account(c.account_id.as_deref(), account));
    if let Some(hit) = cached.as_ref() {
        if hit.available && cache_is_fresh(hit.age_seconds.unwrap_or(i64::MAX), USAGE_CACHE_TTL_SECS) {
            return hit.clone();
        }
    }
    // Another window is asking: serve the cache (age stated), unless that request is abandoned (T1857).
    let now = chrono::Utc::now().timestamp().max(1);
    let since = USAGE_IN_FLIGHT_SINCE.load(Ordering::SeqCst);
    if !latch_is_free(since, now)
        || USAGE_IN_FLIGHT_SINCE
            .compare_exchange(since, now, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
    {
        return cached.unwrap_or_else(|| UsageQuota::unavailable("a usage request is already in flight"));
    }
    if since != 0 {
        log::warn!(
            "usage refresh: the previous request never came back ({}s) - starting a new one",
            now - since
        );
    }
    let _latch = LatchGuard;
    // B379: inside the gap a 429 set, the cache answers (marked stale while the last request failed).
    let rate = USAGE_RATE.lock().map(|r| *r).unwrap_or_default();
    if !rate.may_fetch(now) {
        if let Some(c) = cached.clone().filter(|c| c.available) {
            return match USAGE_LAST_FAILURE.lock().ok().and_then(|f| f.clone()) {
                Some(reason) => mark_stale(c, &reason),
                None => c,
            };
        }
        if rate.last_429 != 0 {
            return UsageQuota::unavailable(
                "the usage endpoint answered 429; the next request waits out the gap it asked for",
            );
        }
    }
    let result = (|| {
        let Some(token) = load_access_token() else {
            return UsageQuota::unavailable(
                "no Claude Code credentials on this machine (neither ~/.claude/.credentials.json nor the Keychain item)",
            );
        };
        let fetched = fetch_usage(&token);
        if let Ok(mut r) = USAGE_RATE.lock() {
            let refused = matches!(&fetched, Err(e) if e.contains("answered 429"));
            *r = r.after(chrono::Utc::now().timestamp().max(1), refused);
        }
        if let Ok(mut f) = USAGE_LAST_FAILURE.lock() {
            *f = fetched.as_ref().err().cloned();
        }
        match fetched {
            Ok(body) => match parse_usage_payload(&body) {
                Some(quota) => {
                    let quota = UsageQuota {
                        account_id: account.map(String::from),
                        ..quota
                    };
                    if let Some(path) = cache_path.as_deref() {
                        write_cache(path, &quota);
                    }
                    quota
                }
                None => {
                    UsageQuota::unavailable("the usage endpoint returned a payload with neither window in it")
                }
            },
            // Offline keeps the last figures with their age; L12 point 7: `mark_stale` carries the
            // failure into the payload so the gauge says so.
            Err(reason) => cached
                .clone()
                .filter(|c| c.available)
                .map(|c| mark_stale(c, &reason))
                .unwrap_or_else(|| UsageQuota::unavailable(reason)),
        }
    })();
    // T1857: a failure leaves a trace in the log.
    if result.available && !result.stale {
        log_recovery();
    } else if let Some(reason) = result.reason.as_deref() {
        log_failure(reason);
    }
    result
}

#[cfg(test)]
mod usage_api_tests {
    //! T1749: the planted cases, plus the two that decide whether the gauge can lie: a missing field
    //! never becomes 0, an unavailable answer carries a reason.
    use super::{
        cache_is_fresh, extract_access_token, parse_usage_payload, usage_curl_args, usage_curl_stdin,
        USAGE_CACHE_TTL_SECS,
    };

    #[test]
    fn the_token_comes_out_of_the_shape_claude_code_actually_writes() {
        // MEASURED: identical in ~/.claude/.credentials.json and the macOS Keychain item.
        let raw = r#"{"claudeAiOauth":{"accessToken":"sk-ant-oat-xyz","refreshToken":"r","expiresAt":1}}"#;
        assert_eq!(extract_access_token(raw).as_deref(), Some("sk-ant-oat-xyz"));
    }

    #[test]
    fn a_credentials_blob_without_a_token_is_none_not_an_empty_bearer() {
        assert_eq!(
            extract_access_token(r#"{"claudeAiOauth":{"accessToken":""}}"#),
            None
        );
        assert_eq!(extract_access_token(r#"{"other":{}}"#), None);
        assert_eq!(extract_access_token("not json"), None);
    }

    #[test]
    fn a_cached_payload_parses_into_both_windows() {
        let body = r#"{"five_hour":{"utilization":12.5,"resets_at":"2026-09-13T19:00:00Z"},
                       "seven_day":{"utilization":48.0,"resets_at":"2026-09-16T12:00:00Z"}}"#;
        let q = parse_usage_payload(body).unwrap();
        assert!(q.available);
        assert_eq!(q.five_hour_pct, Some(12.5));
        assert_eq!(q.five_hour_resets_at.as_deref(), Some("2026-09-13T19:00:00Z"));
        assert_eq!(q.seven_day_pct, Some(48.0));
        assert_eq!(q.reason, None);
    }

    #[test]
    fn a_window_the_api_did_not_report_stays_none_and_never_becomes_zero() {
        let q = parse_usage_payload(r#"{"five_hour":{"utilization":3.0}}"#).unwrap();
        assert_eq!(q.five_hour_pct, Some(3.0));
        assert_eq!(q.seven_day_pct, None, "unknown is not zero");
        assert_eq!(q.five_hour_resets_at, None);
    }

    #[test]
    fn a_payload_with_neither_window_is_refused_rather_than_rendered_empty() {
        assert!(parse_usage_payload(r#"{"something_else":1}"#).is_none());
        assert!(parse_usage_payload("not json").is_none());
    }

    #[test]
    fn the_cache_is_served_inside_the_ttl_and_refetched_after_it() {
        assert!(cache_is_fresh(0, USAGE_CACHE_TTL_SECS));
        assert!(cache_is_fresh(59, USAGE_CACHE_TTL_SECS));
        assert!(
            !cache_is_fresh(60, USAGE_CACHE_TTL_SECS),
            "an expired cache must trigger exactly one fetch"
        );
        // A clock that went backwards must not make a cache immortal.
        assert!(!cache_is_fresh(-5, USAGE_CACHE_TTL_SECS));
    }

    // L12 point 7: a payload served because the refresh failed must SAY so.
    #[test]
    fn a_cached_payload_served_after_a_failed_fetch_is_marked_stale_with_its_reason() {
        let cached = super::UsageQuota {
            available: true,
            reason: None,
            five_hour_pct: Some(10.0),
            age_seconds: Some(900),
            ..Default::default()
        };
        let served = super::mark_stale(cached, "the usage endpoint answered 429");
        assert!(served.stale, "a stale reading must be flagged");
        assert!(served.available, "the figures are still the last true reading");
        assert_eq!(served.five_hour_pct, Some(10.0));
        assert_eq!(served.age_seconds, Some(900), "the age must survive");
        assert!(served.reason.as_deref().unwrap().contains("429"));
    }

    // T1857: readings stopped with the app running and nothing in the log.
    #[test]
    fn a_fetch_that_never_came_back_does_not_hold_the_latch_forever() {
        assert!(super::latch_is_free(0, 1_000), "no fetch in flight");
        assert!(
            !super::latch_is_free(990, 1_000),
            "a fetch 10 s old is still in flight"
        );
        assert!(
            super::latch_is_free(1_000 - super::USAGE_LATCH_ABANDON_SECS, 1_000),
            "a fetch older than the abandon window is gone - a new one may start"
        );
    }

    #[test]
    fn the_latch_is_released_even_when_the_fetch_panics() {
        use std::sync::atomic::Ordering;
        super::USAGE_IN_FLIGHT_SINCE.store(123, Ordering::SeqCst);
        let r = std::panic::catch_unwind(|| {
            let _latch = super::LatchGuard;
            panic!("the fetch blew up");
        });
        assert!(r.is_err());
        assert_eq!(super::USAGE_IN_FLIGHT_SINCE.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn every_failure_has_a_class_and_each_class_is_logged_at_most_every_ten_minutes() {
        assert_eq!(
            super::failure_class("the last refresh failed (the usage endpoint answered 429)"),
            "http-429"
        );
        assert_eq!(
            super::failure_class(
                "the signed-in Claude Code session was refused by the usage endpoint (401/403) - sign in"
            ),
            "signed-out"
        );
        assert_eq!(
            super::failure_class("the usage endpoint answered 503"),
            "http-other"
        );
        assert_eq!(
            super::failure_class("the usage request failed: Could not resolve host"),
            "network"
        );
        assert_eq!(super::failure_class("could not run curl: not found"), "no-curl");
        assert_eq!(
            super::failure_class("no Claude Code credentials on this machine"),
            "no-credentials"
        );
        assert!(super::should_log_failure(None, 1_000));
        assert!(!super::should_log_failure(Some(1_000), 1_000 + 60));
        assert!(super::should_log_failure(
            Some(1_000),
            1_000 + super::FAILURE_LOG_EVERY_SECS
        ));
    }

    /// B381 review: the cache of another account is not served; an old cache without an account is.
    #[test]
    fn a_cached_reading_is_served_only_to_its_own_account() {
        assert!(super::cache_fits_account(Some("acct-1"), Some("acct-1")));
        assert!(!super::cache_fits_account(Some("acct-1"), Some("acct-2")));
        assert!(super::cache_fits_account(None, Some("acct-2")));
        assert!(super::cache_fits_account(Some("acct-1"), None));
    }

    /// B379: what the log showed for hours - a 429, a good reading 60 s later, a 429 again - now
    /// widens the gap and holds it, and it falls back to 60 s only after 30 quiet minutes.
    #[test]
    fn each_429_doubles_the_gap_between_requests_and_it_holds_until_quiet() {
        let t = 10_000;
        let r = super::UsageRate::default();
        assert!(r.may_fetch(t));
        let r = r.after(t, false);
        assert!(!r.may_fetch(t + 59));
        assert!(r.may_fetch(t + 60));
        let r = r.after(t + 60, true);
        assert_eq!(r.gap_now(t + 60), 120);
        assert!(!r.may_fetch(t + 179));
        assert!(r.may_fetch(t + 180));
        // a good reading keeps the gap: no reset to 60 s straight after a 429
        let r = r.after(t + 180, false);
        assert!(!r.may_fetch(t + 240));
        assert!(r.may_fetch(t + 300));
        let r = r.after(t + 300, true).after(t + 540, true).after(t + 1020, true);
        assert_eq!(r.gap_now(t + 1020), super::USAGE_RATE_MAX_GAP_SECS);
        let r = r.after(t + 1020, true);
        assert_eq!(r.gap_now(t + 1020), super::USAGE_RATE_MAX_GAP_SECS);
        // thirty minutes without a 429: back to the cache TTL
        assert_eq!(
            r.gap_now(t + 1020 + super::USAGE_RATE_DECAY_SECS),
            super::USAGE_CACHE_TTL_SECS
        );
        let r = r.after(t + 1020 + super::USAGE_RATE_DECAY_SECS, true);
        assert_eq!(r.gap_now(t + 1020 + super::USAGE_RATE_DECAY_SECS), 120);
    }

    #[test]
    fn an_unavailable_answer_always_says_why_and_carries_no_numbers() {
        let q = super::UsageQuota::unavailable("no credentials on this machine");
        assert!(!q.available);
        assert_eq!(q.reason.as_deref(), Some("no credentials on this machine"));
        assert_eq!(q.five_hour_pct, None);
        assert_eq!(q.seven_day_pct, None);
    }

    /// B273 (audit 3): the bearer token never reaches curl's command line; it goes on stdin as one
    /// config line, and a token that could break out of that line is refused.
    #[test]
    fn without_the_users_opt_in_the_request_is_refused_before_the_token_is_read() {
        // B598 / MZ-4: absent or false = off; only an explicit true goes on to the token.
        for off in [None, Some(false)] {
            let q = super::refused_without_opt_in(off).expect("refused");
            assert!(!q.available && q.off, "off, and says so (I0037)");
            assert_eq!(q.reason.as_deref(), Some(super::USAGE_REQUEST_OFF));
            assert_eq!(q.five_hour_pct, None);
            assert_eq!(q.seven_day_pct, None);
        }
        assert!(super::refused_without_opt_in(Some(true)).is_none());
    }

    #[test]
    fn the_bearer_token_is_on_stdin_not_on_the_command_line() {
        let token = "sk-ant-oat01-mock-token-value";
        let args = usage_curl_args();
        assert!(args.iter().all(|a| !a.contains(token) && !a.contains("Bearer")));
        assert!(args.windows(2).any(|w| w[0] == "--config" && w[1] == "-"));
        // B696: -q must be curl's FIRST argument to keep ~/.curlrc out
        assert_eq!(args[0], "-q");
        assert_eq!(
            usage_curl_stdin(token).as_deref(),
            Some("header = \"Authorization: Bearer sk-ant-oat01-mock-token-value\"\n")
        );
        assert_eq!(usage_curl_stdin("abc\nurl = \"http://evil.example\""), None);
        assert_eq!(usage_curl_stdin("a\"b"), None);
        assert_eq!(usage_curl_stdin("a\\b"), None);
        assert_eq!(usage_curl_stdin(""), None);
    }
}
