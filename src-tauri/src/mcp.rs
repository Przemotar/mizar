//! B632 (T3 plan K12): Claude Code's MCP servers - listed, added and removed ONLY through its own
//! CLI (`claude mcp list / get / add / remove`). Mizar writes no MCP config of its own: the CLI is
//! the contract, so a project never depends on Mizar and the panel can never disagree with Claude
//! Code. The one owner of every `claude mcp` call (s804's list moved here from ccstate.rs).
//!
//! MEASURED on Claude Code 2.1.332 (an isolated CLAUDE_CONFIG_DIR, 2026-11-26):
//!   · `list` prints `name: target (HTTP|SSE) - <status>` (stdio has no type), then, after a blank
//!     line, an optional "MCP config diagnostics" block whose lines also hold `": "`;
//!   · `get <name>` prints `Scope: Local config (...)` and, for a server the CLI can remove,
//!     `To remove this server, run: claude mcp remove <name> -s <scope>`;
//!   · `remove <name>` with no scope fails when the name is in two scopes; with `-s` it removes one;
//!   · `add <name> -s <scope> -t <type> -e K=V... -H "K: V"... -- <command or URL> [args...]` works
//!     for all three types; `-e` / `-H` are variadic, which is why the name goes first and `--`
//!     ends them. A bad name, a duplicate, an unknown server: exit 1 with one line saying so.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::Duration;

/// `list` and `get` health-check every server over the network; `add` / `remove` only write.
const CHECK_LIMIT: Duration = Duration::from_secs(90);
const WRITE_LIMIT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize)]
pub(crate) struct McpServer {
    pub name: String,
    /// The URL or the command line, as the CLI prints it (its type suffix taken off).
    pub url: Option<String>,
    /// `HTTP` / `SSE` when the CLI names one; a stdio server's line names none.
    pub transport: Option<String>,
    /// Verbatim status text from the CLI (e.g. "✔ Connected", "⏸ Pending approval ...").
    pub status: String,
}

/// Parse `claude mcp list`, lines like
///   `claude.ai Google Drive: https://drivemcp.googleapis.com/mcp/v1 - ✔ Connected`
///   `beta: https://mcp.example/mcp (HTTP) - ✘ Failed to connect — ENOTFOUND ...`
/// The name may hold spaces and the URL a colon: split on the FIRST `": "` and the LAST ` - `; a line
/// that does not fit is skipped, never half-parsed. The servers are one run of lines: the blank line
/// after it starts the diagnostics block (2.1.332), which is never read as servers.
pub(crate) fn parse_mcp_list(stdout: &str) -> Vec<McpServer> {
    let mut out = Vec::new();
    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() {
            if out.is_empty() {
                continue;
            }
            break;
        }
        if line.starts_with("Checking") {
            continue;
        }
        let Some((name, rest)) = line.split_once(": ") else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        let (target, status) = match rest.rfind(" - ") {
            Some(i) => (Some(rest[..i].trim()), rest[i + 3..].trim().to_string()),
            None => (None, rest.trim().to_string()),
        };
        if status.is_empty() {
            continue;
        }
        let (url, transport) = match target {
            Some(t) => split_transport(t),
            None => (None, None),
        };
        out.push(McpServer {
            name: name.trim().to_string(),
            url,
            transport,
            status,
        });
    }
    out
}

/// `https://x/mcp (HTTP)` -> (`https://x/mcp`, `HTTP`); a target with no type suffix is kept whole.
fn split_transport(target: &str) -> (Option<String>, Option<String>) {
    for t in ["HTTP", "SSE", "WS", "WebSocket"] {
        let suffix = format!(" ({t})");
        if let Some(head) = target.strip_suffix(&suffix) {
            return (Some(head.trim().to_string()), Some(t.to_string()));
        }
    }
    (Some(target.to_string()), None)
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct McpState {
    pub servers: Vec<McpServer>,
    /// Present when the CLI could not be run at all — the screen must distinguish "no servers"
    /// from "could not ask".
    pub error: Option<String>,
}

/// Audit r2 C4: the folder `claude mcp` runs in - CC reads a project's `.mcp.json` and its local
/// scope from the CURRENT directory. `None` (or a missing folder) = the launcher's own directory.
pub(crate) fn mcp_list_dir(working_dir: Option<&str>) -> Option<PathBuf> {
    let dir = working_dir.map(str::trim).filter(|d| !d.is_empty())?;
    let p = PathBuf::from(dir);
    p.is_dir().then_some(p)
}

struct CliOut {
    ok: bool,
    text: String,
}

const NOT_TRUSTED: &str =
    "this folder is not trusted yet. Open a session here and answer Claude Code's trust question first."; // B900

fn starts_servers(args: &[String]) -> bool {
    matches!(args.first().map(String::as_str), Some("list" | "get"))
}

/// One hidden `claude mcp ...` run in the pane's folder, stdin closed (nothing may prompt), the
/// session-nesting markers scrubbed, given up on after `limit`.
///
/// B900: `list` and `get` ask each server whether it answers, which STARTS it, and a repository can name
/// servers and approve them itself in its settings; so they wait for the user's trust in the folder.
fn run_mcp(args: &[String], working_dir: Option<&str>, limit: Duration) -> Result<CliOut, String> {
    if starts_servers(args) && mcp_list_dir(working_dir).is_some_and(|d| !crate::folder_trust::is_trusted(&d))
    {
        return Err(NOT_TRUSTED.into());
    }
    let path = crate::path::resolve_claude_path()?;
    let mut cmd = crate::silent_command(&path.to_string_lossy());
    cmd.arg("mcp").args(args);
    if let Some(dir) = mcp_list_dir(working_dir) {
        cmd.current_dir(dir);
    }
    crate::sessions::spawn_plan::scrub_child_env(&mut cmd);
    let verb = args.first().map(String::as_str).unwrap_or("");
    let out = crate::diagnostics::output_within(cmd, limit).map_err(|e| match e {
        crate::diagnostics::RunFail::Spawn(e) => format!("could not run claude mcp {verb}: {e}"),
        crate::diagnostics::RunFail::TimedOut => {
            format!("claude mcp {verb} did not finish in {} s", limit.as_secs())
        }
    })?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    Ok(CliOut {
        ok: out.status.success(),
        text: format!("{}\n{}", stdout.trim_end(), stderr.trim_end())
            .trim()
            .to_string(),
    })
}

#[tauri::command]
pub(crate) async fn cc_mcp_servers(working_dir: Option<String>) -> McpState {
    // A network health check: never on the UI thread (the recurring freeze class here).
    tauri::async_runtime::spawn_blocking(move || {
        match run_mcp(&["list".to_string()], working_dir.as_deref(), CHECK_LIMIT) {
            Err(e) => McpState {
                servers: Vec::new(),
                error: Some(format!("claude mcp list: {e}")),
            },
            Ok(o) => McpState {
                servers: parse_mcp_list(&o.text),
                error: None,
            },
        }
    })
    .await
    .unwrap_or(McpState {
        servers: Vec::new(),
        error: Some("claude mcp list: task join failed".into()),
    })
}

/// What `claude mcp get` says about one server: where it is configured and, when the CLI can
/// remove it, the scope its own remove line names.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub(crate) struct McpServerScope {
    /// The CLI's own words, e.g. "Local config (private to you in this project)".
    pub scope_label: Option<String>,
    /// `local` | `user` | `project` from `To remove this server, run: ... -s <scope>`; `None` = the
    /// CLI offers no remove (a claude.ai connector, a plugin's server).
    pub removable_scope: Option<String>,
    /// The CLI's text when it did not answer for this server.
    pub error: Option<String>,
}

pub(crate) fn parse_mcp_get(text: &str, name: &str) -> McpServerScope {
    let scope_label = text
        .lines()
        .find_map(|l| l.trim().strip_prefix("Scope:").map(|s| s.trim().to_string()));
    let remove_prefix = format!("claude mcp remove {name} -s ");
    let removable_scope = text.lines().find_map(|l| {
        let at = l.find(&remove_prefix)?;
        let scope = l[at + remove_prefix.len()..].split_whitespace().next()?;
        SCOPES.contains(&scope).then(|| scope.to_string())
    });
    McpServerScope {
        scope_label,
        removable_scope,
        error: None,
    }
}

#[tauri::command]
pub(crate) async fn cc_mcp_get(name: String, working_dir: Option<String>) -> McpServerScope {
    tauri::async_runtime::spawn_blocking(move || {
        let fail = |e: String| McpServerScope {
            scope_label: None,
            removable_scope: None,
            error: Some(e),
        };
        if name.trim().is_empty() || name.starts_with('-') {
            return fail(format!("not a server name: {name}"));
        }
        match run_mcp(
            &["get".to_string(), name.clone()],
            working_dir.as_deref(),
            CHECK_LIMIT,
        ) {
            Err(e) => fail(e),
            Ok(o) if !o.ok => fail(last_lines(&o.text, 3)),
            Ok(o) => parse_mcp_get(&o.text, &name),
        }
    })
    .await
    .unwrap_or(McpServerScope {
        scope_label: None,
        removable_scope: None,
        error: Some("claude mcp get: task join failed".into()),
    })
}

const SCOPES: [&str; 3] = ["local", "user", "project"];
const TRANSPORTS: [&str; 3] = ["stdio", "http", "sse"];

/// A server to add, as the panel's form holds it. Everything goes to the CLI as separate arguments
/// (no shell), so nothing here is ever quoted or joined.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct McpAddSpec {
    pub name: String,
    pub transport: String,
    pub scope: String,
    /// The command (stdio) or the URL (http / sse).
    pub target: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// `KEY=value`, stdio only.
    #[serde(default)]
    pub env: Vec<String>,
    /// `Name: value`, http / sse only.
    #[serde(default)]
    pub headers: Vec<String>,
}

/// The `claude mcp add` arguments for a spec, or why it cannot be sent. Only a known scope and
/// type reach the CLI, and the name and every value sit where no flag can be read from them (the
/// name first, `--` before the target); the CLI itself judges the rest (the name's characters, a
/// duplicate) and its answer is shown.
pub(crate) fn add_argv(spec: &McpAddSpec) -> Result<Vec<String>, String> {
    let name = spec.name.trim();
    if name.is_empty() {
        return Err("a server needs a name".into());
    }
    if name.starts_with('-') {
        return Err("a name cannot start with -".into());
    }
    if !SCOPES.contains(&spec.scope.as_str()) {
        return Err(format!("unknown scope {}", spec.scope));
    }
    if !TRANSPORTS.contains(&spec.transport.as_str()) {
        return Err(format!("unknown type {}", spec.transport));
    }
    let target = spec.target.trim();
    if target.is_empty() {
        return Err(if spec.transport == "stdio" {
            "a stdio server needs a command".into()
        } else {
            "this server needs a URL".into()
        });
    }
    let mut argv = vec![
        "add".to_string(),
        name.to_string(),
        "-s".to_string(),
        spec.scope.clone(),
        "-t".to_string(),
        spec.transport.clone(),
    ];
    let stdio = spec.transport == "stdio";
    for e in spec.env.iter().map(|e| e.trim()).filter(|e| !e.is_empty()) {
        if !stdio {
            return Err("environment variables are for a stdio server".into());
        }
        match e.split_once('=') {
            Some((k, _)) if !k.trim().is_empty() && !k.starts_with('-') => {}
            _ => return Err(format!("not KEY=value: {e}")),
        }
        argv.push("-e".into());
        argv.push(e.to_string());
    }
    for h in spec.headers.iter().map(|h| h.trim()).filter(|h| !h.is_empty()) {
        if stdio {
            return Err("headers are for an HTTP or SSE server".into());
        }
        match h.split_once(':') {
            Some((k, _)) if !k.trim().is_empty() && !k.starts_with('-') => {}
            _ => return Err(format!("not Name: value: {h}")),
        }
        argv.push("-H".into());
        argv.push(h.to_string());
    }
    argv.push("--".into());
    argv.push(target.to_string());
    if stdio {
        argv.extend(spec.args.iter().filter(|a| !a.is_empty()).cloned());
    } else if spec.args.iter().any(|a| !a.is_empty()) {
        return Err("arguments are for a stdio server".into());
    }
    Ok(argv)
}

/// What a write said: `ok` from the CLI's exit code, `message` its own words (the lines that matter).
#[derive(Debug, Clone, Serialize)]
pub(crate) struct McpWriteResult {
    pub ok: bool,
    pub message: String,
}

/// The last `n` non-empty lines, the config file path lines left out (a machine path is not news).
fn last_lines(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("File modified:"))
        .collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

fn write_result(r: Result<CliOut, String>) -> McpWriteResult {
    match r {
        Err(e) => McpWriteResult {
            ok: false,
            message: e,
        },
        Ok(o) => McpWriteResult {
            ok: o.ok,
            // the headline: `Added stdio MCP server x ...` / `Removed MCP server x ...` / the error
            message: if o.ok {
                o.text
                    .lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty())
                    .unwrap_or("")
                    .to_string()
            } else {
                last_lines(&o.text, 6)
            },
        },
    }
}

#[tauri::command]
pub(crate) async fn cc_mcp_add(spec: McpAddSpec, working_dir: Option<String>) -> McpWriteResult {
    tauri::async_runtime::spawn_blocking(move || match add_argv(&spec) {
        Err(e) => McpWriteResult {
            ok: false,
            message: e,
        },
        // the argv holds secrets (env values, headers): it is never logged
        Ok(argv) => write_result(run_mcp(&argv, working_dir.as_deref(), WRITE_LIMIT)),
    })
    .await
    .unwrap_or(McpWriteResult {
        ok: false,
        message: "claude mcp add: task join failed".into(),
    })
}

pub(crate) fn remove_argv(name: &str, scope: &str) -> Result<Vec<String>, String> {
    if name.trim().is_empty() || name.starts_with('-') {
        return Err(format!("not a server name: {name}"));
    }
    if !SCOPES.contains(&scope) {
        return Err(format!("unknown scope {scope}"));
    }
    Ok(vec![
        "remove".into(),
        name.to_string(),
        "-s".into(),
        scope.to_string(),
    ])
}

#[tauri::command]
pub(crate) async fn cc_mcp_remove(
    name: String,
    scope: String,
    working_dir: Option<String>,
) -> McpWriteResult {
    tauri::async_runtime::spawn_blocking(move || match remove_argv(&name, &scope) {
        Err(e) => McpWriteResult {
            ok: false,
            message: e,
        },
        Ok(argv) => write_result(run_mcp(&argv, working_dir.as_deref(), WRITE_LIMIT)),
    })
    .await
    .unwrap_or(McpWriteResult {
        ok: false,
        message: "claude mcp remove: task join failed".into(),
    })
}

#[cfg(test)]
mod tests {
    /// B900: the two commands that start a folder's servers wait for its trust; the edits do not.
    #[test]
    fn b900_only_list_and_get_start_servers() {
        let is = |verb: &str| super::starts_servers(&[verb.to_string()]);
        assert!(is("list") && is("get"));
        assert!(!is("add") && !is("remove"));
    }

    use super::*;

    fn spec(transport: &str, target: &str) -> McpAddSpec {
        McpAddSpec {
            name: "alpha".into(),
            transport: transport.into(),
            scope: "local".into(),
            target: target.into(),
            args: vec![],
            env: vec![],
            headers: vec![],
        }
    }

    #[test]
    fn parse_mcp_list_reads_the_real_cli_output() {
        // VERBATIM from `claude mcp list` on this machine, 2026-07-31.
        let out = parse_mcp_list(
            "Checking MCP server health…\n\n\
             claude.ai Google Drive: https://drivemcp.googleapis.com/mcp/v1 - ✔ Connected\n\
             claude.ai Gmail: https://gmailmcp.googleapis.com/mcp/v1 - ✔ Connected\n",
        );
        assert_eq!(out.len(), 2);
        // The name contains spaces and the URL contains a colon — the reason this splits on the
        // first ": " and the last " - " instead of naive whitespace.
        assert_eq!(out[0].name, "claude.ai Google Drive");
        assert_eq!(
            out[0].url.as_deref(),
            Some("https://drivemcp.googleapis.com/mcp/v1")
        );
        assert_eq!(out[0].transport, None);
        assert_eq!(out[0].status, "✔ Connected");
    }

    /// B632: the 2.1.332 shape (isolated config, mock names): a type suffix on HTTP / SSE lines, a
    /// pending project server, and the diagnostics block after a blank line, whose lines hold ": "
    /// and must not become servers.
    #[test]
    fn b632_parse_mcp_list_reads_2_1_332_and_stops_at_the_diagnostics() {
        let out = parse_mcp_list(
            "Checking MCP server health…\n\n\
             beta: https://mcp.example.invalid/mcp (HTTP) - ✘ Failed to connect — ENOTFOUND: getaddrinfo ENOTFOUND mcp.example.invalid\n\
             gamma: npx gamma-server - ⏸ Pending approval (run `claude` to approve)\n\
             alpha: node ./alpha.js - ✘ Failed to connect — CONNECTION_CLOSED: Connection closed\n\
             eta: https://e.invalid/sse (SSE) - ✘ Failed to connect — SSE error: getaddrinfo ENOTFOUND e.invalid\n\
             \n\
             MCP config diagnostics ⚠\n\
             \n\
             For help configuring MCP servers, see: https://code.claude.com/docs/en/mcp\n\
             \n\
             [Conflicting scopes]\n\
             ├ Server \"alpha\" is defined in multiple scopes with different endpoints: user (node other.js), local (node ./alpha.js).\n\
             └ Keep the correct endpoint and remove the others: `claude mcp remove alpha -s user` or `claude mcp remove alpha -s local`\n",
        );
        let names: Vec<&str> = out.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["beta", "gamma", "alpha", "eta"]);
        assert_eq!(out[0].url.as_deref(), Some("https://mcp.example.invalid/mcp"));
        assert_eq!(out[0].transport.as_deref(), Some("HTTP"));
        assert!(out[0].status.starts_with("✘ Failed to connect — ENOTFOUND"));
        assert_eq!(out[1].url.as_deref(), Some("npx gamma-server"));
        assert_eq!(out[1].transport, None);
        assert!(out[1].status.starts_with("⏸ Pending approval"));
        assert_eq!(out[3].transport.as_deref(), Some("SSE"));
    }

    /// Audit r2: the warning shape MEASURED from `claude mcp list` (CC 2.1.281; neutral names): the
    /// status is CC's own, kept whole.
    #[test]
    fn parse_mcp_list_keeps_a_warning_status_whole() {
        let out = parse_mcp_list(
            "claude.ai Notes: https://notes.example.workers.dev/mcp - ! Connected · tools fetch failed — Invalid result for tools/list: missing required resultType — servers implementing protocol revision 2026-07-28 MUST include it (the absent-means-complete bridge applies only to earlier-revision servers)\n",
        );
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].name, "claude.ai Notes");
        assert_eq!(
            out[0].url.as_deref(),
            Some("https://notes.example.workers.dev/mcp")
        );
        assert!(
            out[0].status.starts_with("! Connected · tools fetch failed"),
            "{}",
            out[0].status
        );
    }

    /// Visual audit r2 C4: `claude mcp` runs in the pane's folder when there is one.
    #[test]
    fn mcp_list_runs_in_the_panes_folder_only_when_it_exists() {
        let here = std::env::temp_dir();
        assert_eq!(mcp_list_dir(Some(&here.to_string_lossy())), Some(here.clone()));
        assert_eq!(mcp_list_dir(Some("  ")), None);
        assert_eq!(mcp_list_dir(None), None);
        assert_eq!(mcp_list_dir(Some("Z:/definitely/not/here/s852")), None);
    }

    #[test]
    fn parse_mcp_list_skips_what_it_cannot_read_rather_than_half_reading_it() {
        assert!(parse_mcp_list("").is_empty());
        assert!(parse_mcp_list("Checking MCP server health…").is_empty());
        assert!(
            parse_mcp_list("No MCP servers configured. Use `claude mcp add` to add a server.").is_empty()
        );
        assert!(parse_mcp_list("no colon here").is_empty());
        assert!(parse_mcp_list("name: ").is_empty()); // no status → not a server row
                                                      // A server with no URL still counts: the status is the load-bearing part.
        let one = parse_mcp_list("local-thing: ✔ Connected");
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].url, None);
        assert_eq!(one[0].status, "✔ Connected");
    }

    /// B632: `get`'s own scope line and remove line (2.1.332, mock names); a server it offers no
    /// remove for (a claude.ai connector) is not removable here.
    #[test]
    fn b632_parse_mcp_get_reads_the_scope_and_the_clis_own_remove_line() {
        let local = parse_mcp_get(
            "alpha:\n  Scope: Local config (private to you in this project)\n  Status: ✘ Failed to connect\n  Type: stdio\n  Command: node\n\nTo remove this server, run: claude mcp remove alpha -s local\n",
            "alpha",
        );
        assert_eq!(
            local.scope_label.as_deref(),
            Some("Local config (private to you in this project)")
        );
        assert_eq!(local.removable_scope.as_deref(), Some("local"));
        let user = parse_mcp_get(
            "beta:\n  Scope: User config (available in all your projects)\n\nTo remove this server, run: claude mcp remove beta -s user\n",
            "beta",
        );
        assert_eq!(user.removable_scope.as_deref(), Some("user"));
        let connector = parse_mcp_get(
            "claude.ai Docs:\n  Scope: claude.ai\n  Status: ✔ Connected\n",
            "claude.ai Docs",
        );
        assert_eq!(connector.scope_label.as_deref(), Some("claude.ai"));
        assert_eq!(connector.removable_scope, None);
        // another server's remove line is not this one's
        let other = parse_mcp_get(
            "To remove this server, run: claude mcp remove alphabet -s user",
            "alpha",
        );
        assert_eq!(other.removable_scope, None);
    }

    /// B632: the add arguments in the order 2.1.332 accepted for all three types (measured): the
    /// name first, the variadic -e / -H after it, `--` before the target.
    #[test]
    fn b632_add_argv_puts_the_name_first_and_the_target_after_the_separator() {
        let mut s = spec("stdio", "node");
        s.args = vec!["./z.js".into(), "--flag".into(), "two words".into()];
        s.env = vec!["A=1".into(), " ".into(), "B=x=y".into()];
        assert_eq!(
            add_argv(&s).unwrap(),
            [
                "add",
                "alpha",
                "-s",
                "local",
                "-t",
                "stdio",
                "-e",
                "A=1",
                "-e",
                "B=x=y",
                "--",
                "node",
                "./z.js",
                "--flag",
                "two words"
            ]
        );
        let mut h = spec("http", " https://mcp.example.invalid/x ");
        h.scope = "project".into();
        h.headers = vec!["X-Api-Key: abc".into()];
        assert_eq!(
            add_argv(&h).unwrap(),
            [
                "add",
                "alpha",
                "-s",
                "project",
                "-t",
                "http",
                "-H",
                "X-Api-Key: abc",
                "--",
                "https://mcp.example.invalid/x"
            ]
        );
    }

    /// B632: nothing but a known scope and type reaches the CLI, and no value can be read as a flag.
    #[test]
    fn b632_add_argv_refuses_what_is_not_a_server() {
        let bad = |f: fn(&mut McpAddSpec)| {
            let mut s = spec("stdio", "node");
            f(&mut s);
            add_argv(&s).is_err()
        };
        assert!(bad(|s| s.name = " ".into()));
        assert!(bad(|s| s.name = "--scope".into()));
        assert!(bad(|s| s.scope = "managed".into()));
        assert!(bad(|s| s.transport = "ws".into()));
        assert!(bad(|s| s.target = "  ".into()));
        assert!(bad(|s| s.env = vec!["NOEQUALS".into()]));
        assert!(bad(|s| s.env = vec!["-x=1".into()]));
        assert!(bad(|s| s.headers = vec!["X: y".into()])); // headers on stdio
        let mut h = spec("sse", "https://e.invalid/sse");
        h.env = vec!["A=1".into()];
        assert!(add_argv(&h).is_err());
        h.env = vec![];
        h.args = vec!["x".into()];
        assert!(add_argv(&h).is_err());
        assert!(remove_argv("alpha", "managed").is_err());
        assert!(remove_argv("-s", "user").is_err());
        assert_eq!(
            remove_argv("alpha", "user").unwrap(),
            ["remove", "alpha", "-s", "user"]
        );
    }

    #[test]
    fn b632_a_write_reports_the_clis_own_words_without_the_file_path() {
        let ok = write_result(Ok(CliOut {
            ok: true,
            text: "Added stdio MCP server alpha with command: node ./a.js to local config\nFile modified: /opt/x/.claude.json".into(),
        }));
        assert!(ok.ok);
        assert_eq!(
            ok.message,
            "Added stdio MCP server alpha with command: node ./a.js to local config"
        );
        let no = write_result(Ok(CliOut {
            ok: false,
            text: "\nMCP server alpha already exists in local config".into(),
        }));
        assert!(!no.ok);
        assert_eq!(no.message, "MCP server alpha already exists in local config");
    }
}
