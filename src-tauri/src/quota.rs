//! The usage answer the gauges' poll gets. D0078 (his decision 2026-12-02): Mizar shows usage only
//! from what Claude Code itself reports in its status line (`rate_limits`, read by the statusline
//! feed). The request this module made - Claude Code's subscription OAuth token, read from
//! `~/.claude/.credentials.json` or the Keychain, sent to Anthropic's usage endpoint - is gone:
//! Anthropic's terms keep that token for Claude Code and claude.ai, so a third-party app using it puts
//! the user's account at risk. The command stays, so the poll and older pages get one plain answer.

/// The file the removed request cached its answer in; a sign-in still deletes a leftover one.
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

/// The one answer: no request, figures from Claude Code's status line only.
pub(crate) const USAGE_FROM_STATUS_LINE: &str =
    "Mizar shows only the usage Claude Code reports in its status line; it never reads Claude Code's sign-in token";

/// The poll's answer, always the same: nothing is read, nothing is sent. `opt_in` is ignored (an
/// older page still passes it).
#[tauri::command]
pub async fn read_usage_quota(opt_in: Option<bool>) -> Result<UsageQuota, String> {
    let _ = opt_in;
    Ok(UsageQuota {
        off: true,
        ..UsageQuota::unavailable(USAGE_FROM_STATUS_LINE)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // D0078: whatever the caller asks, no token is read and no request is made - the answer is the
    // fixed 'status line only' one
    #[test]
    fn d0078_the_usage_command_never_reads_the_token() {
        for opt_in in [None, Some(false), Some(true)] {
            let q = tauri::async_runtime::block_on(read_usage_quota(opt_in)).unwrap();
            assert!(q.off && !q.available, "{q:?}");
            assert_eq!(q.reason.as_deref(), Some(USAGE_FROM_STATUS_LINE));
            assert_eq!((q.five_hour_pct, q.seven_day_pct), (None, None));
        }
    }
}
