//! T1843 installer card 2 (s850) - the RELEASE channel against a LOCAL feed.
//!
//! A throwaway minisign key pair is generated inside each test (nothing is read from disk, nothing
//! is committed), a `tiny_http` server on 127.0.0.1 serves `latest.json` + the payload, and the app
//! under test is a mock Tauri app whose `plugins.updater.pubkey` is the test key. The planted
//! negatives are the point: a signature from another key and a payload changed after signing must
//! both be refused.
//!
//! An integration test, not a unit test, because the mock app links comctl32's `TaskDialogIndirect`,
//! which needs the Common-Controls v6 manifest that `build.rs` embeds into test targets only.

use base64::Engine;
use claude_launcher_lib::release_update::{check_feed, download_verified, feed_plan, plugin, UpdateEvent};
use std::io::Cursor;
use std::sync::Arc;

struct Keys {
    /// base64 of the `.pub` file text, the format `plugins.updater.pubkey` takes.
    pubkey_b64: String,
    kp: minisign::KeyPair,
}

fn throwaway_keys() -> Keys {
    let kp = minisign::KeyPair::generate_unencrypted_keypair().unwrap();
    let pub_text = kp.pk.to_box().unwrap().into_string();
    Keys {
        pubkey_b64: base64::engine::general_purpose::STANDARD.encode(pub_text),
        kp,
    }
}

/// base64 of the `.sig` file text, the format `latest.json` carries.
fn sign(keys: &Keys, payload: &[u8], version: &str) -> String {
    let sig = minisign::sign(
        Some(&keys.kp.pk),
        &keys.kp.sk,
        Cursor::new(payload),
        Some(&format!("timestamp:0\tfile:setup.exe\tversion:{version}")),
        Some("throwaway test key"),
    )
    .unwrap();
    base64::engine::general_purpose::STANDARD.encode(sig.into_string())
}

/// Serves `/latest.json` and `/setup.exe` until the test ends. Returns the feed URL.
fn serve(version: &str, signature: &str, payload: Vec<u8>) -> String {
    let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
    let port = server.server_addr().to_ip().unwrap().port();
    let base = format!("http://127.0.0.1:{port}");
    let manifest = serde_json::json!({
        "version": version,
        "notes": "test release",
        "pub_date": "2026-09-24T00:00:00Z",
        "platforms": {
            tauri_plugin_updater::target().unwrap(): {
                "url": format!("{base}/setup.exe"),
                "signature": signature,
            }
        }
    })
    .to_string();
    std::thread::spawn(move || {
        for req in server.incoming_requests() {
            let body = if req.url().ends_with("latest.json") {
                manifest.clone().into_bytes()
            } else {
                payload.clone()
            };
            let _ = req.respond(tiny_http::Response::from_data(body));
        }
    });
    format!("{base}/latest.json")
}

fn app_trusting(pubkey_b64: &str) -> tauri::App<tauri::test::MockRuntime> {
    let mut ctx = tauri::test::mock_context(tauri::test::noop_assets());
    ctx.config_mut().plugins.0.insert(
        "updater".into(),
        // B574: the shipped setting, read from tauri.conf.json, so dropping it there fails a test
        serde_json::json!({ "pubkey": pubkey_b64, "endpoints": [], "requireSignedVersion": shipped_require_signed_version() }),
    );
    tauri::test::mock_builder().plugin(plugin()).build(ctx).unwrap()
}

/// B574: `plugins.updater.requireSignedVersion` as tauri.conf.json ships it.
fn shipped_require_signed_version() -> bool {
    let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    conf["plugins"]["updater"]["requireSignedVersion"]
        .as_bool()
        .unwrap_or(false)
}

fn run<T>(f: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(f)
}

#[test]
fn a_correctly_signed_update_is_found_downloaded_and_verified() {
    let keys = throwaway_keys();
    let payload = b"pretend installer v99".to_vec();
    let feed = serve("99.0.0", &sign(&keys, &payload, "99.0.0"), payload.clone());
    let app = app_trusting(&keys.pubkey_b64);
    let urls = feed_plan(&[], &keys.pubkey_b64, Some(&feed)).unwrap();

    let update = run(check_feed(app.handle(), urls))
        .unwrap()
        .expect("99.0.0 > 0.1.0 is offered");
    assert_eq!(update.version, "99.0.0");
    assert_eq!(update.body.as_deref(), Some("test release"));

    let mut events = Vec::new();
    let bytes = run(download_verified(&update, |e| events.push(e))).unwrap();
    assert_eq!(bytes, payload);
    assert!(matches!(events.last(), Some(UpdateEvent::Downloaded)));
}

#[test]
fn a_signature_from_another_key_is_refused() {
    // The planted negative: the feed is reachable, the payload is intact, but the signature was
    // made with a key this app does not trust. Nothing may come back to install.
    let trusted = throwaway_keys();
    let attacker = throwaway_keys();
    let payload = b"tampered installer".to_vec();
    let feed = serve("99.0.0", &sign(&attacker, &payload, "99.0.0"), payload);
    let app = app_trusting(&trusted.pubkey_b64);
    let urls = feed_plan(&[], &trusted.pubkey_b64, Some(&feed)).unwrap();

    let update = run(check_feed(app.handle(), urls)).unwrap().expect("offered");
    let err = run(download_verified(&update, |_| {})).unwrap_err();
    assert!(err.contains("does not match this app's signing key"), "{err}");
    assert!(err.contains("nothing was installed"), "{err}");
}

#[test]
fn b574_a_signature_that_names_no_version_is_refused() {
    // A replay of an old release whose signature (CLI 2.10) recorded no version, announced under a
    // higher number: with the shipped requireSignedVersion the download is refused.
    assert!(
        shipped_require_signed_version(),
        "tauri.conf.json ships requireSignedVersion"
    );
    let keys = throwaway_keys();
    let payload = b"an older release".to_vec();
    let sig = minisign::sign(
        Some(&keys.kp.pk),
        &keys.kp.sk,
        Cursor::new(payload.clone()),
        Some("timestamp:0\tfile:setup.exe"),
        Some("throwaway test key"),
    )
    .unwrap();
    let sig = base64::engine::general_purpose::STANDARD.encode(sig.into_string());
    let feed = serve("99.0.0", &sig, payload);
    let app = app_trusting(&keys.pubkey_b64);
    let urls = feed_plan(&[], &keys.pubkey_b64, Some(&feed)).unwrap();
    let update = run(check_feed(app.handle(), urls)).unwrap().expect("offered");
    assert!(run(download_verified(&update, |_| {})).is_err());
}

#[test]
fn a_payload_changed_after_signing_is_refused() {
    let keys = throwaway_keys();
    let signed = b"the real installer".to_vec();
    let served = b"the real installer, patched".to_vec();
    let feed = serve("99.0.0", &sign(&keys, &signed, "99.0.0"), served);
    let app = app_trusting(&keys.pubkey_b64);
    let urls = feed_plan(&[], &keys.pubkey_b64, Some(&feed)).unwrap();

    let update = run(check_feed(app.handle(), urls)).unwrap().expect("offered");
    assert!(run(download_verified(&update, |_| {})).is_err());
}

#[test]
fn a_feed_that_is_not_newer_offers_nothing() {
    let keys = throwaway_keys();
    let payload = b"old".to_vec();
    let feed = serve("0.1.0", &sign(&keys, &payload, "0.1.0"), payload);
    let app = app_trusting(&keys.pubkey_b64);
    let urls = feed_plan(&[], &keys.pubkey_b64, Some(&feed)).unwrap();
    assert!(run(check_feed(app.handle(), urls)).unwrap().is_none());
}

#[test]
fn an_unreachable_feed_is_an_error_not_up_to_date() {
    let keys = throwaway_keys();
    // Bind then drop: the port is closed when the check runs.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let app = app_trusting(&keys.pubkey_b64);
    let urls = feed_plan(
        &[],
        &keys.pubkey_b64,
        Some(&format!("http://127.0.0.1:{port}/latest.json")),
    )
    .unwrap();
    assert!(run(check_feed(app.handle(), urls)).is_err());
}
