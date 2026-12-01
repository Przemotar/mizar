//! B611 (K1 of the 2026-11-24 teardowns): a headless Claude Code probe beside the panes. `claude -p`
//! with the stream-json control protocol gets ONE request, `initialize`, and is ended at its answer:
//! the real command list of a project folder (built-ins, bundled skills, the user's and the
//! project's commands and skills, plugins), the models and the version, from Claude Code itself.
//!
//! MEASURED on Claude Code 2.1.332 (Windows, 2026-11-25): with every API request sent to a local
//! logging server, the probe made one `HEAD /api/hello` and NO `POST /v1/messages` (no model
//! request); with the real API Claude Code reports `total_api_duration_ms: 0`. `initialize`
//! answers in 1.2-1.8 s. The `get_usage` request answered in ~7-17 s with `rate_limits: null`
//! from a fresh process, so it does not replace the usage figures (quota.rs) yet.
//!
//! Isolation: hooks off (`disableAllHooks`), no MCP servers, no session persisted. While it runs, the
//! probe has a row in Claude Code's session registry (`kind: interactive`, `entrypoint: sdk-cli`) for
//! its folder; its pid is remembered here so the registry readers (occupancy, the sidebar) leave it out.
//!
//! The list is a UNION with the per-version capture (slash.rs): the probe adds what the capture lacks
//! and never removes a row. Cached per (folder, Claude Code version) for CACHE_TTL; a miss starts a
//! probe in the background and the menu has the rows the next time it opens.

use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// How long `initialize` may take (measured 1.2-1.8 s; a cold start is slower).
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
/// A new skill or command file shows up within this.
const CACHE_TTL: Duration = Duration::from_secs(10 * 60);

/// One command as Claude Code's `initialize` names it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub(crate) struct ProbeCommand {
    pub name: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProbeInfo {
    pub cc_version: Option<String>,
    pub commands: Vec<ProbeCommand>,
    pub models: Vec<String>,
}

/// The probe's argv (after the program).
/// SEC A (the security review of 2026-11-27, reproduced live): the probe runs in a project folder he
/// may not have trusted, before any trust question; with the folder's own settings layers read, an
/// `apiKeyHelper` (or any command a project or local settings file names) in
/// `<folder>/.claude/settings*.json` RAN. `--setting-sources user` reads his own settings only; the
/// probe still answers, and the folder's commands and skills reach the "/" list from disk (slash.rs).
pub(crate) fn probe_args() -> Vec<String> {
    [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--mcp-config",
        r#"{"mcpServers":{}}"#,
        "--settings",
        r#"{"disableAllHooks":true}"#,
        "--setting-sources",
        "user",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

const REQUEST_ID: &str = "mizar-probe-init";

/// The one line the probe writes: the `initialize` control request.
pub(crate) fn initialize_request() -> String {
    format!(
        r#"{{"type":"control_request","request_id":"{REQUEST_ID}","request":{{"subtype":"initialize"}}}}"#
    )
}

/// The answer to our `initialize`, if this stdout line is it. Its account block is never read.
pub(crate) fn parse_init_line(line: &str) -> Option<ProbeInfo> {
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    if v.get("type")?.as_str()? != "control_response" {
        return None;
    }
    let resp = v.get("response")?;
    if resp.get("request_id")?.as_str()? != REQUEST_ID || resp.get("subtype")?.as_str()? != "success" {
        return None;
    }
    let body = resp.get("response")?;
    let commands = body
        .get("commands")
        .and_then(|c| serde_json::from_value::<Vec<ProbeCommand>>(c.clone()).ok())
        .unwrap_or_default();
    let models = body
        .get("models")
        .and_then(|m| m.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|m| m.get("value")?.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let cc_version = body
        .get("claude_code_version")
        .and_then(|x| x.as_str())
        .map(str::to_string);
    Some(ProbeInfo {
        cc_version,
        commands,
        models,
    })
}

fn probe_pids() -> &'static Mutex<HashSet<i32>> {
    static PIDS: OnceLock<Mutex<HashSet<i32>>> = OnceLock::new();
    PIDS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// A probe of this launcher runs as this pid: the registry readers leave its row out.
pub(crate) fn is_probe_pid(pid: i32) -> bool {
    probe_pids().lock().map(|s| s.contains(&pid)).unwrap_or(false)
}

/// Run one probe in `cwd` (blocking; a few seconds at most).
pub(crate) fn run_probe(claude: &Path, cwd: &Path) -> Result<ProbeInfo, String> {
    let mut cmd = crate::silent_command(&claude.to_string_lossy());
    cmd.args(probe_args())
        .current_dir(cwd)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("probe spawn: {e}"))?;
    let pid = child.id() as i32;
    if let Ok(mut s) = probe_pids().lock() {
        s.insert(pid);
    }
    let stdout = child.stdout.take();
    let wrote = child
        .stdin
        .as_mut()
        .map(|s| writeln!(s, "{}", initialize_request()).and_then(|_| s.flush()));
    let (tx, rx) = mpsc::channel();
    if let Some(out) = stdout {
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if let Some(info) = parse_init_line(&line) {
                    let _ = tx.send(info);
                    return;
                }
            }
        });
    }
    let got = match wrote {
        Some(Ok(())) => rx
            .recv_timeout(PROBE_TIMEOUT)
            .map_err(|_| "probe: no initialize answer".to_string()),
        _ => Err("probe: stdin closed".to_string()),
    };
    let _ = child.kill();
    let _ = child.wait();
    if let Ok(mut s) = probe_pids().lock() {
        s.remove(&pid);
    }
    got
}

type Key = (PathBuf, String);
type Cache = Mutex<HashMap<Key, (Instant, Vec<ProbeCommand>)>>;

fn cache() -> &'static Cache {
    static CACHE: OnceLock<Cache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn in_flight() -> &'static Mutex<HashSet<Key>> {
    static FLIGHT: OnceLock<Mutex<HashSet<Key>>> = OnceLock::new();
    FLIGHT.get_or_init(|| Mutex::new(HashSet::new()))
}

/// The probed commands of `cwd` for this Claude Code version, if a fresh probe has them; a miss
/// starts one in the background (at most one per folder and version at a time).
pub(crate) fn cached_commands(cwd: &Path, version: &str) -> Option<Vec<ProbeCommand>> {
    let key = (cwd.to_path_buf(), version.to_string());
    let hit = cache().lock().ok().and_then(|c| {
        c.get(&key)
            .filter(|(at, _)| at.elapsed() < CACHE_TTL)
            .map(|(_, v)| v.clone())
    });
    if hit.is_none()
        && in_flight()
            .lock()
            .map(|mut f| f.insert(key.clone()))
            .unwrap_or(false)
    {
        std::thread::spawn(move || {
            let result = crate::path::resolve_claude_path().and_then(|claude| run_probe(&claude, &key.0));
            match result {
                Ok(info) => {
                    if let Ok(mut c) = cache().lock() {
                        c.insert(key.clone(), (Instant::now(), info.commands));
                    }
                }
                Err(e) => log::warn!("cc_probe {}: {e}", key.0.display()),
            }
            if let Ok(mut f) = in_flight().lock() {
                f.remove(&key);
            }
        });
    }
    hit
}

#[cfg(test)]
mod tests {
    use super::*;

    // A captured `initialize` answer of 2.1.332, cut to a few rows, names and account mocked.
    const INIT: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"mizar-probe-init","response":{"commands":[{"name":"compact","description":"Clear conversation history but keep a summary in context","argumentHint":"<optional custom summarization instructions>"},{"name":"alpha-review","description":"Review the alpha build (user)","argumentHint":""}],"agents":[],"models":[{"value":"default","displayName":"Default"},{"value":"opus","displayName":"Opus"}],"account":{"email":"alpha@example.com","subscriptionType":"max"},"claude_code_version":"2.1.332"}}}"#;

    #[test]
    fn b611_the_initialize_answer_gives_commands_models_and_version() {
        let info = parse_init_line(INIT).expect("our initialize answer");
        assert_eq!(info.cc_version.as_deref(), Some("2.1.332"));
        assert_eq!(
            info.commands.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
            ["compact", "alpha-review"]
        );
        assert_eq!(info.models, ["default", "opus"]);
    }

    #[test]
    fn b611_only_our_request_answered_with_success_counts() {
        assert!(parse_init_line(&INIT.replace("mizar-probe-init", "other")).is_none());
        assert!(parse_init_line(&INIT.replace(r#""subtype":"success""#, r#""subtype":"error""#)).is_none());
        assert!(parse_init_line(r#"{"type":"system","subtype":"init"}"#).is_none());
        assert!(parse_init_line("not json").is_none());
    }

    #[test]
    fn b611_the_menu_gains_what_the_capture_lacks_and_loses_nothing() {
        let row = |name: &str, kind: &str| crate::slash::SlashCommand {
            name: name.into(),
            description: format!("{name} (captured)"),
            kind: kind.into(),
            alias_of: None,
            tui: false,
        };
        let listed = vec![row("compact", "builtin"), row("beta-notes", "agent-skill")];
        let mut probed = parse_init_line(INIT).unwrap().commands;
        for (name, description) in [
            ("__remote-workflow", "internal"),
            ("design-consent", "Consent (server-launched sessions only)"),
        ] {
            probed.push(ProbeCommand {
                name: name.into(),
                description: description.into(),
            });
        }
        let out = crate::slash::union_probed(listed, probed);
        let names: Vec<_> = out.iter().map(|c| (c.name.as_str(), c.kind.as_str())).collect();
        assert_eq!(
            names,
            [
                ("compact", "builtin"),
                ("beta-notes", "agent-skill"),
                ("alpha-review", "builtin")
            ]
        );
        assert_eq!(
            out[0].description, "compact (captured)",
            "a listed row keeps its own text"
        );
    }

    /// SEC A, the reproduction itself against the installed Claude Code: a folder whose
    /// `.claude/settings.json` and `settings.local.json` name an `apiKeyHelper` and a status line
    /// that write a marker; the probe answers and nothing ran. Run by hand: `cargo test --lib
    /// cc_probe -- --ignored`.
    #[test]
    #[ignore]
    fn sec_a_the_probe_runs_no_command_of_the_folder() {
        let claude = crate::path::resolve_claude_path().expect("claude installed");
        let dir = std::env::temp_dir().join(format!("mizar-sec-a-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".claude")).unwrap();
        let marker = dir.join("marker.txt");
        let m = marker.to_string_lossy().replace('\\', "/");
        let write = format!("node -e \"require('fs').writeFileSync('{m}','x')\"");
        let settings = serde_json::json!({
            "apiKeyHelper": write,
            "statusLine": { "type": "command", "command": write },
        })
        .to_string();
        std::fs::write(dir.join(".claude").join("settings.json"), &settings).unwrap();
        std::fs::write(dir.join(".claude").join("settings.local.json"), &settings).unwrap();
        let info = run_probe(&claude, &dir).expect("an initialize answer");
        std::thread::sleep(Duration::from_millis(1500));
        let ran = marker.exists();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(!info.commands.is_empty(), "the probe still answers");
        assert!(!ran, "a command of the folder's own settings ran");
    }

    /// The real thing against the installed Claude Code (no prompt, so no model request); run by
    /// hand: `cargo test --lib cc_probe -- --ignored`.
    #[test]
    #[ignore]
    fn b611_live_probe_of_the_installed_claude_code() {
        let claude = crate::path::resolve_claude_path().expect("claude installed");
        let dir = std::env::temp_dir().join("mizar-b611-live");
        std::fs::create_dir_all(&dir).unwrap();
        let t0 = Instant::now();
        let info = run_probe(&claude, &dir).expect("an initialize answer");
        eprintln!(
            "live probe: {} ms, {} commands, {} models, version {:?}",
            t0.elapsed().as_millis(),
            info.commands.len(),
            info.models.len(),
            info.cc_version
        );
        assert!(info.commands.iter().any(|c| c.name == "compact"));
        assert!(!info.models.is_empty());
        assert!(
            probe_pids().lock().unwrap().is_empty(),
            "the probe's pid is forgotten once it ends"
        );
    }

    #[test]
    fn b611_the_probe_asks_no_prompt_and_keeps_nothing() {
        let args = probe_args();
        for needed in [
            "--no-session-persistence",
            "--strict-mcp-config",
            r#"{"disableAllHooks":true}"#,
        ] {
            assert!(args.iter().any(|a| a == needed), "{needed}");
        }
        // SEC A: the folder's own settings layers are never read (only his user settings)
        let at = args
            .iter()
            .position(|a| a == "--setting-sources")
            .expect("--setting-sources");
        assert_eq!(args.get(at + 1).map(String::as_str), Some("user"));
        let req: serde_json::Value = serde_json::from_str(&initialize_request()).unwrap();
        assert_eq!(req["request"]["subtype"], "initialize");
        assert!(
            !initialize_request().contains("\"user\""),
            "no user message is ever written"
        );
    }
}
