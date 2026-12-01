//! B612: privacy you can check. Every host Mizar itself talks to is in [`OUTBOUND`], with why; the
//! places that go out check it before they do (quota.rs's `curl`, release_update.rs's update
//! feed, [`get_text`] for Claude Code's release number), and the window's page cannot go out at all (its CSP `connect-src` is the IPC channel
//! only). The tests below fail on a host added to either caller or to the update feed, on a new
//! way out of the process (an HTTP client crate, another `curl`, a socket to a remote address), and
//! on a page CSP that lets the page connect anywhere. Claude Code's own traffic is Claude Code's.

/// The hosts Mizar connects to, each with what it is for. README § Privacy lists the same.
pub(crate) const OUTBOUND: &[(&str, &str)] = &[
    (
        "api.anthropic.com",
        "the 5-hour / 7-day usage figures, with Claude Code's stored login (quota.rs)",
    ),
    (
        "github.com",
        "the update check and the signed installer (the release feed, release_update.rs)",
    ),
    (
        "storage.googleapis.com",
        "the newest Claude Code version number, from Claude Code's own release bucket (cc_update.rs)",
    ),
];

/// B627: a shared host is reached only under its one path (any other bucket there is refused).
const PINNED_PATH: &[(&str, &str)] = &[(
    "storage.googleapis.com",
    "/claude-code-dist-86c565f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases/",
)];

/// This machine: the local control server, a test feed.
const LOCAL: &[&str] = &["127.0.0.1", "localhost", "[::1]"];

/// The host of an `http(s)://` URL, lower-cased; None for anything else.
pub(crate) fn host_of(url: &str) -> Option<String> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let host_port = authority.rsplit('@').next()?;
    let host = if host_port.starts_with('[') {
        host_port.split_inclusive(']').next()?
    } else {
        host_port.split(':').next()?
    };
    (!host.is_empty()).then(|| host.to_ascii_lowercase())
}

/// May Mizar connect to `url`? Only an allowed host over https, or this machine.
pub(crate) fn allowed(url: &str) -> bool {
    let Some(host) = host_of(url) else { return false };
    if LOCAL.contains(&host.as_str()) {
        return true;
    }
    if !url.starts_with("https://") || !OUTBOUND.iter().any(|(h, _)| *h == host) {
        return false;
    }
    match PINNED_PATH.iter().find(|(h, _)| *h == host) {
        Some((_, prefix)) => path_of(url).is_some_and(|p| p.starts_with(prefix) && !p.contains("..")),
        None => true,
    }
}

/// The path of an `http(s)://` URL (from its first `/`), None when it has none.
fn path_of(url: &str) -> Option<&str> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    rest.find('/').map(|i| &rest[i..])
}

/// B627: a small text answer from an allowed `https` URL, through `curl` (no HTTP stack in this
/// crate; quota.rs explains why), capped at 8 s and 4 KB; an error says why in a few words.
pub(crate) fn get_text(url: &str) -> Result<String, String> {
    if !allowed(url) {
        return Err(refusal(url));
    }
    let out = crate::silent_command("curl")
        .args([
            "-q", // B696: first, so ~/.curlrc never shapes the request
            "-sS",
            "-f",
            "--max-time",
            "8",
            "--max-filesize",
            "4096",
            "-H",
            &format!("User-Agent: claude-launcher/{}", env!("CARGO_PKG_VERSION")),
            url,
        ])
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("could not run curl: {e}"))?;
    if !out.status.success() {
        let why = String::from_utf8_lossy(&out.stderr)
            .trim()
            .chars()
            .take(160)
            .collect::<String>();
        return Err(if why.is_empty() {
            "the request failed".into()
        } else {
            why
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// The refusal both callers give.
pub(crate) fn refusal(url: &str) -> String {
    format!(
        "refused: {} is not on Mizar's list of hosts it may contact (net_allow.rs)",
        host_of(url).unwrap_or_else(|| "this address".into())
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn e14_only_the_listed_hosts_over_https_or_this_machine() {
        assert!(allowed("https://api.anthropic.com/api/oauth/usage"));
        assert!(allowed(
            "https://github.com/alpha/mizar/releases/latest/download/latest.json"
        ));
        assert!(allowed("http://127.0.0.1:4317/feed.json"));
        assert!(
            !allowed("http://api.anthropic.com/api/oauth/usage"),
            "plain http to a remote host"
        );
        assert!(!allowed("https://telemetry.example.com/v1/events"));
        assert!(!allowed("https://github.com.evil.example/x"));
        assert!(!allowed("https://user@evil.example/x"));
        assert!(!allowed("ftp://github.com/x"));
        assert_eq!(host_of("https://GitHub.com:443/a"), Some("github.com".into()));
    }

    #[test]
    fn e14_a_shared_host_only_under_its_pinned_path() {
        assert!(allowed(crate::cc_update::release_url("latest").as_str()));
        assert!(allowed(crate::cc_update::release_url("stable").as_str()));
        assert!(!allowed("https://storage.googleapis.com/someone-elses-bucket/x"));
        assert!(!allowed("https://storage.googleapis.com/"));
        assert!(!allowed(
            "https://storage.googleapis.com/claude-code-dist-86c565f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases/../../x"
        ));
    }

    fn src_files(dir: &std::path::Path, out: &mut Vec<(String, String)>) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                src_files(&p, out);
            } else if p.extension().is_some_and(|x| x == "rs") {
                let name = p.to_string_lossy().replace('\\', "/");
                out.push((name, std::fs::read_to_string(&p).unwrap()));
            }
        }
    }

    /// The code of a file without its `#[cfg(test)]` modules (a test may dial its own server).
    fn shipped(text: &str) -> &str {
        text.find("#[cfg(test)]").map_or(text, |i| &text[..i])
    }

    #[test]
    fn e14_the_ways_out_are_the_known_ones() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut files = Vec::new();
        src_files(&root.join("src"), &mut files);
        let mut curl = Vec::new();
        for (name, text) in &files {
            let code = shipped(text);
            // the needles are built, so this file does not read as a spawn itself (the ratchet's owners)
            let spawns_curl = ["command", "Command::new"]
                .iter()
                .any(|f| code.contains(&format!("{f}(\"curl\")")));
            if spawns_curl {
                curl.push(name.rsplit('/').next().unwrap().to_string());
            }
            for client in [
                "reqwest::",
                "ureq::",
                "hyper::Client",
                "isahc::",
                "attohttpc::",
                "UdpSocket::bind",
            ] {
                assert!(!code.contains(client), "{name}: {client} is a new way out of the process (B612: add its host to OUTBOUND and its caller to this test)");
            }
            for line in code.lines().filter(|l| l.contains("TcpStream::connect")) {
                assert!(
                    line.contains("127.0.0.1") || line.contains("localhost"),
                    "{name}: a socket to a remote address: {line}"
                );
            }
        }
        curl.sort();
        assert_eq!(
            curl,
            ["net_allow.rs", "quota.rs"],
            "curl runs only for the usage figures and net_allow's checked get_text"
        );
        let cargo = std::fs::read_to_string(root.join("Cargo.toml")).unwrap();
        for client in ["reqwest", "ureq", "isahc", "attohttpc", "surf"] {
            let direct = cargo.lines().any(|l| {
                l.trim_start().starts_with(&format!("{client} "))
                    || l.trim_start().starts_with(&format!("{client}="))
            });
            assert!(!direct, "Cargo.toml depends on the HTTP client {client} directly");
        }
    }

    #[test]
    fn e14_the_callers_and_the_feed_stay_on_the_list() {
        assert!(allowed(crate::quota::USAGE_URL), "the usage call's host");
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let conf: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(root.join("tauri.conf.json")).unwrap()).unwrap();
        let endpoints = conf["plugins"]["updater"]["endpoints"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        assert!(!endpoints.is_empty());
        for e in endpoints {
            assert!(allowed(e.as_str().unwrap()), "update feed {e} is not on the list");
        }
        let csp = conf["app"]["security"]["csp"].as_str().unwrap();
        let connect = csp
            .split(';')
            .map(str::trim)
            .find(|d| d.starts_with("connect-src"))
            .unwrap();
        for source in connect.split_whitespace().skip(1) {
            assert!(
                ["'self'", "ipc:", "http://ipc.localhost"].contains(&source),
                "the page may connect to {source} (CSP connect-src)"
            );
        }
    }
}
