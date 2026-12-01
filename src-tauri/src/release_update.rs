//! T1843 (s850) - the RELEASE update channel: signed installers from an update feed, through
//! `tauri-plugin-updater`.
//!
//! Driven from Rust so `LC_UPDATE_ENDPOINT` can point a test build at a local `latest.json`. The
//! override changes WHERE the app looks, never WHAT it trusts: every download is verified against
//! `plugins.updater.pubkey`, which has no override. An empty key or feed list is `unconfigured`,
//! never "up to date".

use std::path::Path;
use std::time::Duration;

use parking_lot::Mutex;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::Runtime;
use tauri::Url;
use tauri_plugin_updater::{Update, UpdaterExt};

/// Test-only feed override (a URL). Documented in the README's contributor section.
pub const ENDPOINT_ENV: &str = "LC_UPDATE_ENDPOINT";
/// B630: the same for the beta feed (a local test feed).
pub const BETA_ENDPOINT_ENV: &str = "LC_UPDATE_BETA_ENDPOINT";

/// B630 (T3 plan, his word 2026-11-24): which feed a copy follows. Stable by default; Beta is his
/// opt-in in Settings > Updates and reads the beta feed beside the stable one.
#[derive(serde::Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    #[default]
    Stable,
    Beta,
}

/// B630: the beta feed beside a stable one - GitHub's moving `beta` release (a prerelease, so
/// `releases/latest` stays the stable feed): `.../releases/latest/download/latest.json` becomes
/// `.../releases/download/beta/latest.json`. None for a feed of another shape.
pub fn beta_feed_url(stable: &str) -> Option<String> {
    stable
        .contains("/releases/latest/download/")
        .then(|| stable.replacen("/releases/latest/download/", "/releases/download/beta/", 1))
}

/// B630: is `candidate` a newer version than `than`? Semver, so 0.2.1 (the promoted stable) is newer
/// than 0.2.1-beta.3 and 0.2.1-beta.3 newer than 0.2.0. An unreadable version is never newer.
pub fn newer_version(candidate: &str, than: &str) -> bool {
    match (semver::Version::parse(candidate), semver::Version::parse(than)) {
        (Ok(c), Ok(t)) => c > t,
        (Ok(_), Err(_)) => true,
        _ => false,
    }
}

/// B630: what a channel asks. Stable: the stable feed. Beta: both, and the newer answer wins; a beta
/// feed that fails (no beta published yet) leaves the stable answer; only both failing is an error.
pub async fn check_channel<R: Runtime>(
    app: &tauri::AppHandle<R>,
    stable: Vec<Url>,
    beta: Option<Vec<Url>>,
) -> Result<Option<Update>, String> {
    let Some(beta) = beta else {
        return check_feed(app, stable).await;
    };
    let from_beta = check_feed(app, beta).await;
    let from_stable = check_feed(app, stable).await;
    match (from_beta, from_stable) {
        (Err(b), Err(s)) => Err(format!("{s} (beta feed: {b})")),
        (Err(b), Ok(s)) => {
            log::info!("beta feed not read ({b}); the stable answer stands");
            Ok(s)
        }
        (Ok(b), Err(s)) => {
            log::info!("stable feed not read ({s}); the beta answer stands");
            Ok(b)
        }
        (Ok(Some(b)), Ok(Some(s))) => Ok(Some(if newer_version(&s.version, &b.version) {
            s
        } else {
            b
        })),
        (Ok(b), Ok(s)) => Ok(b.or(s)),
    }
}
const CHECK_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum UpdateCheck {
    Current {
        current: String,
        /// B614: the version the last apply handed to the installer, when it did not land.
        #[serde(skip_serializing_if = "Option::is_none")]
        failed_install: Option<String>,
    },
    Available {
        current: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        failed_install: Option<String>,
        version: String,
        notes: Option<String>,
        date: Option<String>,
    },
    Unconfigured {
        current: String,
        reason: String,
    },
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum UpdateEvent {
    Progress { downloaded: u64, total: Option<u64> },
    Downloaded,
    Installing,
}

/// The update the last check found; `update_install` installs exactly that one.
#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Update>>);

/// Which feed to read, or why there is none. Pure: `configured` = `plugins.updater.endpoints`,
/// `pubkey` = `plugins.updater.pubkey`, `override_url` = `LC_UPDATE_ENDPOINT`.
pub fn feed_plan(
    configured: &[String],
    pubkey: &str,
    override_url: Option<&str>,
) -> Result<Vec<Url>, String> {
    if pubkey.trim().is_empty() {
        return Err("no signing key in this build".into());
    }
    let raw: Vec<&str> = match override_url.map(str::trim).filter(|s| !s.is_empty()) {
        Some(u) => vec![u],
        None => configured.iter().map(String::as_str).collect(),
    };
    if raw.is_empty() {
        return Err("no update feed address in this build".into());
    }
    raw.iter()
        .map(|u| {
            let url = Url::parse(u).map_err(|e| format!("bad update feed address {u}: {e}"))?;
            // B424 (the update proof, 2026-11-20): the plugin's own https rule is switched off in
            // tauri.conf.json (`dangerousInsecureTransportProtocol`) so a LOCAL test feed can be
            // plain http; this rule takes its place for everything else. Every download is still
            // checked against the compiled-in key, whatever the transport.
            if url.scheme() == "https" || is_loopback(&url) {
                Ok(url)
            } else {
                Err(format!(
                    "an update feed must use https (or be this machine's own address): {u}"
                ))
            }
        })
        .collect()
}

/// `127.0.0.1`, `::1` or `localhost`: a feed on this machine (a test, never a release).
fn is_loopback(url: &Url) -> bool {
    url.scheme() == "http"
        && url.host_str().is_some_and(|h| {
            h.eq_ignore_ascii_case("localhost")
                || h.trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        })
}

/// `plugins.updater` from the app config: (endpoints, pubkey).
fn configured_feed<R: Runtime>(app: &tauri::AppHandle<R>) -> (Vec<String>, String) {
    let cfg = app.config().plugins.0.get("updater");
    let endpoints = cfg
        .and_then(|c| c.get("endpoints"))
        .and_then(|e| e.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
        .unwrap_or_default();
    let pubkey = cfg
        .and_then(|c| c.get("pubkey"))
        .and_then(|p| p.as_str())
        .unwrap_or_default()
        .to_string();
    (endpoints, pubkey)
}

/// Ask the feed. `Ok(None)` = the feed answered and nothing newer exists.
pub async fn check_feed<R: Runtime>(
    app: &tauri::AppHandle<R>,
    endpoints: Vec<Url>,
) -> Result<Option<Update>, String> {
    // B418 (6): on Windows the installer path calls process::exit(0) after this hook, so no
    // RunEvent::Exit follows. Setting the hook replaces the plugin's default, which only ran
    // `cleanup_before_exit`; both run here.
    // B612: the feed only from a host on Mizar's list (or this machine, a test feed)
    if let Some(bad) = endpoints.iter().find(|u| !crate::net_allow::allowed(u.as_str())) {
        return Err(crate::net_allow::refusal(bad.as_str()));
    }
    let handle = app.clone();
    let updater = app
        .updater_builder()
        .on_before_exit(move || {
            crate::control_token::remove_written_files();
            handle.cleanup_before_exit();
        })
        .endpoints(endpoints)
        .map_err(|e| e.to_string())?
        .timeout(CHECK_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| e.to_string())
}

/// Download and verify. The plugin checks the signature against the compiled-in key before it
/// returns the bytes, so an `Err` here means nothing can be installed.
pub async fn download_verified(
    update: &Update,
    mut on_event: impl FnMut(UpdateEvent),
) -> Result<Vec<u8>, String> {
    // B612: the installer only from a host on Mizar's list
    if !crate::net_allow::allowed(update.download_url.as_str()) {
        return Err(crate::net_allow::refusal(update.download_url.as_str()));
    }
    let mut downloaded: u64 = 0;
    let mut finished = false;
    let result = update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                on_event(UpdateEvent::Progress { downloaded, total });
            },
            || finished = true,
        )
        .await;
    if finished {
        on_event(UpdateEvent::Downloaded);
    }
    result.map_err(|e| match e {
        tauri_plugin_updater::Error::Minisign(_)
        | tauri_plugin_updater::Error::SignedVersionMismatch { .. }
        | tauri_plugin_updater::Error::MissingSignedVersion
        | tauri_plugin_updater::Error::Base64(_)
        | tauri_plugin_updater::Error::SignatureUtf8(_) => {
            format!("the download does not match this app's signing key ({e}); nothing was installed")
        }
        other => format!("download failed ({other}); nothing was installed"),
    })
}

/// B630: the beta channel's feed: its override, else the beta release beside each stable feed.
/// Err = this build has no beta feed (a stable copy is unaffected).
pub fn beta_plan(
    configured: &[String],
    pubkey: &str,
    override_url: Option<&str>,
) -> Result<Vec<Url>, String> {
    let derived: Vec<String> = configured.iter().filter_map(|u| beta_feed_url(u)).collect();
    if !override_url.map(str::trim).is_some_and(|u| !u.is_empty()) && derived.is_empty() {
        return Err("this build has no beta feed".into());
    }
    feed_plan(&derived, pubkey, override_url)
}

#[tauri::command]
pub(crate) async fn update_check(
    app: tauri::AppHandle,
    pending: tauri::State<'_, PendingUpdate>,
    channel: Option<UpdateChannel>,
) -> Result<UpdateCheck, String> {
    let current = app.package_info().version.to_string();
    let (configured, pubkey) = configured_feed(&app);
    let override_url = std::env::var(ENDPOINT_ENV).ok();
    let endpoints = match feed_plan(&configured, &pubkey, override_url.as_deref()) {
        Ok(e) => e,
        Err(reason) => return Ok(UpdateCheck::Unconfigured { current, reason }),
    };
    // B630: the beta channel reads the beta feed beside the stable one
    let beta = match channel.unwrap_or_default() {
        UpdateChannel::Stable => None,
        UpdateChannel::Beta => {
            let beta_override = std::env::var(BETA_ENDPOINT_ENV).ok();
            match beta_plan(&configured, &pubkey, beta_override.as_deref()) {
                Ok(b) => Some(b),
                Err(reason) => return Ok(UpdateCheck::Unconfigured { current, reason }),
            }
        }
    };
    // B424: a quiet automatic check that failed said nothing anywhere; the log says why now.
    let found = check_channel(&app, endpoints, beta)
        .await
        .inspect_err(|e| log::warn!("update check failed: {e}"))?;
    let failed_install = attempt_dir(&app).and_then(|d| crate::update_outcome::take_failed(&d, &current));
    let answer = match &found {
        None => UpdateCheck::Current {
            current,
            failed_install,
        },
        Some(u) => UpdateCheck::Available {
            current,
            failed_install,
            version: u.version.clone(),
            notes: u.body.clone(),
            date: u.date.map(|d| d.to_string()),
        },
    };
    *pending.0.lock() = found;
    Ok(answer)
}

/// B143: a verified download held until the user restarts, keyed by version so a newer check never
/// installs an older download.
#[derive(Default)]
pub struct ReadyUpdate(Mutex<Option<(String, Vec<u8>)>>);

/// B143: download (and verify) the update on offer without installing it. Idempotent per version:
/// a second call for a version already held returns at once.
#[tauri::command]
pub(crate) async fn update_download(
    pending: tauri::State<'_, PendingUpdate>,
    ready: tauri::State<'_, ReadyUpdate>,
    on_event: Channel<UpdateEvent>,
) -> Result<String, String> {
    let update = pending
        .0
        .lock()
        .clone()
        .ok_or("no update on offer; check for updates first")?;
    if ready.0.lock().as_ref().is_some_and(|(v, _)| *v == update.version) {
        let _ = on_event.send(UpdateEvent::Downloaded);
        return Ok(update.version);
    }
    let bytes = download_verified(&update, |ev| {
        let _ = on_event.send(ev);
    })
    .await?;
    *ready.0.lock() = Some((update.version.clone(), bytes));
    Ok(update.version)
}

/// B143: install the download `update_download` holds, then restart.
#[tauri::command]
pub(crate) async fn update_apply(
    app: tauri::AppHandle,
    pending: tauri::State<'_, PendingUpdate>,
    ready: tauri::State<'_, ReadyUpdate>,
) -> Result<(), String> {
    let update = pending
        .0
        .lock()
        .clone()
        .ok_or("no update on offer; check for updates first")?;
    let bytes = match ready.0.lock().take() {
        Some((v, b)) if v == update.version => b,
        _ => return Err("the update is not downloaded yet".into()),
    };
    log::info!(
        "release update: installing {} (downloaded earlier)",
        update.version
    );
    // B614: the next start says so if the installer does not leave this version behind
    if let Some(d) = attempt_dir(&app) {
        crate::update_outcome::note_attempt(&d, &update.version);
    }
    update
        .install(bytes)
        .map_err(|e| format!("install failed ({e})"))?;
    crate::control_token::restart_app(&app);
}

/// B614: where the apply notes the version it hands to the installer.
fn attempt_dir<R: Runtime>(app: &tauri::AppHandle<R>) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    app.path().app_local_data_dir().ok()
}

/// The plugin; its config is `plugins.updater` in `tauri.conf.json`.
pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R, tauri_plugin_updater::Config> {
    tauri_plugin_updater::Builder::new().build()
}

/// T1843 installer card 3 - which update channels this copy offers.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct UpdateChannels {
    /// Signed releases from the update feed.
    pub release: bool,
    /// Rebuild from the launcher's source checkout (`rebuild.rs`).
    pub source: bool,
}

/// Pure (design s850 § 2.6). `source_dir` = the launcher source checkout, `None` when there is none.
/// A binary running from that checkout's build output updates from source only (an installer would
/// not replace it); an installed copy gets releases, plus source when a checkout is known.
/// `windows` makes the path comparison case-insensitive.
pub fn resolve_channels(running_exe: &Path, source_dir: Option<&Path>, windows: bool) -> UpdateChannels {
    let Some(source) = source_dir else {
        return UpdateChannels {
            release: true,
            source: false,
        };
    };
    let norm = |p: &Path| {
        let s = p.to_string_lossy().replace('\\', "/");
        if windows {
            s.to_lowercase()
        } else {
            s
        }
    };
    let target = format!(
        "{}/",
        norm(&source.join("src-tauri").join("target")).trim_end_matches('/')
    );
    let from_build_output = norm(running_exe).starts_with(&target);
    UpdateChannels {
        release: !from_build_output,
        source: true,
    }
}

#[tauri::command]
pub(crate) async fn update_channels(app: tauri::AppHandle) -> Result<UpdateChannels, String> {
    let running = std::env::current_exe().map_err(|e| format!("current_exe: {e}"))?;
    let source = tokio::task::spawn_blocking(move || crate::rebuild::launcher_source_dir(&app).ok())
        .await
        .map_err(|e| format!("update_channels join: {e}"))?;
    Ok(resolve_channels(&running, source.as_deref(), cfg!(windows)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b630_the_beta_feed_is_the_moving_beta_release_beside_the_stable_one() {
        assert_eq!(
            beta_feed_url("https://github.com/alpha/mizar/releases/latest/download/latest.json").as_deref(),
            Some("https://github.com/alpha/mizar/releases/download/beta/latest.json")
        );
        assert_eq!(beta_feed_url("http://127.0.0.1:4317/latest.json"), None);
        assert_eq!(
            beta_plan(&[], "key", None).unwrap_err(),
            "this build has no beta feed"
        );
        let shipped = vec!["https://github.com/alpha/mizar/releases/latest/download/latest.json".to_string()];
        assert_eq!(
            beta_plan(&shipped, "key", None).unwrap()[0].as_str(),
            "https://github.com/alpha/mizar/releases/download/beta/latest.json"
        );
    }

    #[test]
    fn b630_a_promoted_stable_passes_its_betas_and_a_beta_passes_the_last_stable() {
        assert!(newer_version("0.2.1", "0.2.1-beta.3"));
        assert!(newer_version("0.2.1-beta.3", "0.2.0"));
        assert!(newer_version("0.2.1-beta.10", "0.2.1-beta.9"));
        assert!(!newer_version("0.2.0", "0.2.1-beta.1"));
        assert!(!newer_version("garbage", "0.2.0"));
    }

    #[test]
    fn a_stranger_without_a_source_checkout_sees_only_releases() {
        let c = resolve_channels(Path::new(r"C:\mock\AppData\Local\App\app.exe"), None, true);
        assert_eq!(
            c,
            UpdateChannels {
                release: true,
                source: false
            }
        );
    }

    #[test]
    fn a_binary_running_from_the_checkout_build_output_is_source_only() {
        let src = Path::new(r"C:\repo\tools\claude-launcher");
        let exe = Path::new(r"C:\repo\tools\claude-launcher\src-tauri\target\release\claude-launcher.exe");
        assert_eq!(
            resolve_channels(exe, Some(src), true),
            UpdateChannels {
                release: false,
                source: true
            }
        );
        // Windows paths are case-insensitive: the same file in another case is still the build output.
        let lower = Path::new(r"c:\REPO\tools\claude-launcher\src-tauri\target\debug\claude-launcher.exe");
        assert!(!resolve_channels(lower, Some(src), true).release);
    }

    #[test]
    fn an_installed_copy_with_a_known_checkout_gets_both() {
        let src = Path::new("/opt/dev/claude-launcher");
        let exe = Path::new("/Applications/Claude Launcher.app/Contents/MacOS/claude-launcher");
        assert_eq!(
            resolve_channels(exe, Some(src), false),
            UpdateChannels {
                release: true,
                source: true
            }
        );
    }

    #[test]
    fn a_sibling_directory_that_only_shares_a_prefix_is_not_the_build_output() {
        // `.../src-tauri/target-other/...` must not count as `.../src-tauri/target/...`.
        let src = Path::new("/opt/dev/claude-launcher");
        let exe = Path::new("/opt/dev/claude-launcher/src-tauri/target-other/claude-launcher");
        assert!(resolve_channels(exe, Some(src), false).release);
        // Linux is case-sensitive: a case difference is a different directory.
        let exe = Path::new("/opt/dev/Claude-Launcher/src-tauri/target/release/claude-launcher");
        assert!(resolve_channels(exe, Some(src), false).release);
    }

    const KEY: &str = "dGVzdA==";

    #[test]
    fn no_key_means_no_channel_not_up_to_date() {
        let err = feed_plan(&["https://example.invalid/latest.json".into()], "", None).unwrap_err();
        assert!(err.contains("no signing key"), "{err}");
    }

    #[test]
    fn no_feed_address_means_no_channel() {
        let err = feed_plan(&[], KEY, None).unwrap_err();
        assert!(err.contains("no update feed"), "{err}");
    }

    #[test]
    fn the_env_override_replaces_the_configured_feed() {
        let urls = feed_plan(
            &["https://example.invalid/latest.json".into()],
            KEY,
            Some("http://127.0.0.1:9/latest.json"),
        )
        .unwrap();
        assert_eq!(urls, vec![Url::parse("http://127.0.0.1:9/latest.json").unwrap()]);
        // An empty override is no override.
        let urls = feed_plan(&["https://example.invalid/latest.json".into()], KEY, Some("  ")).unwrap();
        assert_eq!(urls[0].host_str(), Some("example.invalid"));
    }

    #[test]
    fn b424_plain_http_only_for_this_machines_own_feed() {
        for ok in [
            "http://127.0.0.1:8765/latest.json",
            "http://localhost/latest.json",
            "http://[::1]:9/l.json",
        ] {
            assert!(feed_plan(&[], KEY, Some(ok)).is_ok(), "{ok} is a local test feed");
        }
        for bad in [
            "http://example.invalid/latest.json",
            "http://10.0.0.5/latest.json",
            "ftp://127.0.0.1/l.json",
        ] {
            assert!(feed_plan(&[], KEY, Some(bad)).is_err(), "{bad} must be refused");
            assert!(
                feed_plan(&[bad.into()], KEY, None).is_err(),
                "{bad} configured must be refused"
            );
        }
    }

    #[test]
    fn a_malformed_feed_address_is_an_error_not_a_silent_skip() {
        assert!(feed_plan(&[], KEY, Some("not a url")).is_err());
    }
}
