// s804: Claude Code's OWN configuration for the launcher's inspector screens (`/permissions`,
// `/hooks`, `/mcp`, `/skills`). Everything is READ from the authority; nothing writes (mutation stays
// with CC's own TUI command, which the pane hands off to; a copy of another app's mutable state is a
// second source of truth). The authority, MEASURED:
//   · permissions -> the settings chain (`settings.local.json`, then `settings.json`; project before
//     user);
//   · hooks       -> the same chain, `hooks` (CC's own screen is read-only too);
//   · MCP         -> `claude mcp list`, NOT a file: `~/.claude.json`'s `mcpServers` was EMPTY with three
//     account-level servers live, whose status exists only as a live answer;
//   · skills      -> the skill directories; the `/skills` on / off state has NO local store (only
//     `skillUsage` counters), so this reports what EXISTS and never what is on.

use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};

/// CC's settings files, most specific first. Mirrors `model::cc_settings_chain`; kept separate so
/// the two can diverge if CC's precedence ever does.
fn settings_chain(working_dir: Option<&str>) -> Vec<PathBuf> {
    let mut chain = Vec::new();
    if let Some(dir) = working_dir.map(str::trim).filter(|d| !d.is_empty()) {
        let base = Path::new(dir).join(".claude");
        chain.push(base.join("settings.local.json"));
        chain.push(base.join("settings.json"));
    }
    if let Some(home) = dirs::home_dir() {
        let base = home.join(".claude");
        chain.push(base.join("settings.local.json"));
        chain.push(base.join("settings.json"));
    }
    chain
}

fn read_json(path: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// A permission rule with WHERE it came from: the same rule means something else in a project file
/// than in the user file ("why is this allowed?").
#[derive(Debug, Clone, Serialize)]
pub(crate) struct PermissionEntry {
    /// `allow` | `ask` | `deny`
    pub kind: String,
    pub rule: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct PermissionsState {
    pub default_mode: Option<String>,
    pub default_mode_source: Option<String>,
    pub entries: Vec<PermissionEntry>,
    /// Files that were actually read — so an empty screen can say "nothing configured" instead of
    /// leaving the operator guessing whether the reader simply failed.
    pub sources_read: Vec<String>,
}

#[tauri::command]
pub(crate) fn cc_permissions(working_dir: Option<String>) -> PermissionsState {
    let mut out = PermissionsState {
        default_mode: None,
        default_mode_source: None,
        entries: Vec::new(),
        sources_read: Vec::new(),
    };
    for path in settings_chain(working_dir.as_deref()) {
        let Some(doc) = read_json(&path) else { continue };
        let label = path.display().to_string();
        out.sources_read.push(label.clone());
        let Some(perms) = doc.get("permissions") else {
            continue;
        };
        // Most specific wins, so only the FIRST file that names a mode sets it.
        if out.default_mode.is_none() {
            if let Some(m) = perms.get("defaultMode").and_then(|v| v.as_str()) {
                out.default_mode = Some(m.to_string());
                out.default_mode_source = Some(label.clone());
            }
        }
        for kind in ["allow", "ask", "deny"] {
            let Some(arr) = perms.get(kind).and_then(|v| v.as_array()) else {
                continue;
            };
            for item in arr {
                if let Some(rule) = item.as_str() {
                    out.entries.push(PermissionEntry {
                        kind: kind.to_string(),
                        rule: rule.to_string(),
                        source: label.clone(),
                    });
                }
            }
        }
    }
    out
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct HookEntry {
    pub event: String,
    /// The tool/matcher the hook is scoped to, when it has one.
    pub matcher: Option<String>,
    pub command: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct HooksState {
    pub entries: Vec<HookEntry>,
    pub sources_read: Vec<String>,
}

/// Flatten CC's `hooks` shape `{ Event: [ { matcher?, hooks: [ { command } ] } ] }`. An unrecognised
/// shape yields fewer rows, never a panic or an invented one.
pub(crate) fn hooks_from_doc(doc: &Value, source: &str) -> Vec<HookEntry> {
    let mut out = Vec::new();
    let Some(map) = doc.get("hooks").and_then(|v| v.as_object()) else {
        return out;
    };
    for (event, groups) in map {
        let Some(groups) = groups.as_array() else { continue };
        for group in groups {
            let matcher = group.get("matcher").and_then(|v| v.as_str()).map(str::to_string);
            let Some(hooks) = group.get("hooks").and_then(|v| v.as_array()) else {
                continue;
            };
            for h in hooks {
                let command = h
                    .get("command")
                    .and_then(|v| v.as_str())
                    .unwrap_or("(no command)")
                    .to_string();
                out.push(HookEntry {
                    event: event.clone(),
                    matcher: matcher.clone(),
                    command,
                    source: source.to_string(),
                });
            }
        }
    }
    out
}

/// B407: async + `spawn_blocking` (it reads the settings chain from disk: the threading gate). A
/// failed join reads as "no hooks, no sources", like a machine with no settings files.
#[tauri::command]
pub(crate) async fn cc_hooks(working_dir: Option<String>) -> HooksState {
    tauri::async_runtime::spawn_blocking(move || cc_hooks_blocking(working_dir))
        .await
        .unwrap_or_else(|_| HooksState {
            entries: Vec::new(),
            sources_read: Vec::new(),
        })
}

fn cc_hooks_blocking(working_dir: Option<String>) -> HooksState {
    let mut out = HooksState {
        entries: Vec::new(),
        sources_read: Vec::new(),
    };
    for path in settings_chain(working_dir.as_deref()) {
        let Some(doc) = read_json(&path) else { continue };
        let label = path.display().to_string();
        out.sources_read.push(label.clone());
        out.entries.extend(hooks_from_doc(&doc, &label));
    }
    out
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct McpServer {
    pub name: String,
    pub url: Option<String>,
    /// Verbatim status text from the CLI (e.g. "✔ Connected", "△ needs authentication").
    pub status: String,
}

/// Parse `claude mcp list`, lines like
///   `claude.ai Google Drive: https://drivemcp.googleapis.com/mcp/v1 - ✔ Connected`
/// The name may hold spaces and the URL a colon: split on the FIRST `": "` and the LAST ` - `; a line
/// that does not fit is skipped, never half-parsed.
pub(crate) fn parse_mcp_list(stdout: &str) -> Vec<McpServer> {
    let mut out = Vec::new();
    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with("Checking") {
            continue;
        }
        let Some((name, rest)) = line.split_once(": ") else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        let (url, status) = match rest.rfind(" - ") {
            Some(i) => (
                Some(rest[..i].trim().to_string()),
                rest[i + 3..].trim().to_string(),
            ),
            None => (None, rest.trim().to_string()),
        };
        if status.is_empty() {
            continue;
        }
        out.push(McpServer {
            name: name.trim().to_string(),
            url,
            status,
        });
    }
    out
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct McpState {
    pub servers: Vec<McpServer>,
    /// Present when the CLI could not be run at all — the screen must distinguish "no servers"
    /// from "could not ask".
    pub error: Option<String>,
}

/// Audit r2 C4: the folder `claude mcp list` runs in - CC reads a project's `.mcp.json` from the
/// CURRENT directory. `None` (or a missing folder) = the launcher's own directory.
pub(crate) fn mcp_list_dir(working_dir: Option<&str>) -> Option<PathBuf> {
    let dir = working_dir.map(str::trim).filter(|d| !d.is_empty())?;
    let p = PathBuf::from(dir);
    p.is_dir().then_some(p)
}

#[tauri::command]
pub(crate) async fn cc_mcp_servers(working_dir: Option<String>) -> McpState {
    // `claude mcp list` performs a health check over the network, so it must not run on the UI
    // thread (the recurring freeze class in this codebase).
    tauri::async_runtime::spawn_blocking(move || {
        let path = match crate::path::resolve_claude_path() {
            Ok(p) => p,
            Err(e) => {
                return McpState {
                    servers: Vec::new(),
                    error: Some(e),
                }
            }
        };
        let mut cmd = std::process::Command::new(&path);
        cmd.arg("mcp").arg("list");
        if let Some(dir) = mcp_list_dir(working_dir.as_deref()) {
            cmd.current_dir(dir);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW — no console flash
        }
        match cmd.output() {
            Err(e) => McpState {
                servers: Vec::new(),
                error: Some(format!("claude mcp list: {e}")),
            },
            Ok(o) => {
                let text = String::from_utf8_lossy(&o.stdout);
                McpState {
                    servers: parse_mcp_list(&text),
                    error: None,
                }
            }
        }
    })
    .await
    .unwrap_or(McpState {
        servers: Vec::new(),
        error: Some("claude mcp list: task join failed".into()),
    })
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct SkillEntry {
    pub name: String,
    /// `project` | `user`
    pub scope: String,
    pub description: String,
}

/// The skills that EXIST, per scope; never enabled / disabled (no local store; confident "on" badges
/// would be invented). The screen hands off to `/skills` for toggling.
///
/// B407: async + `spawn_blocking` (it walks the skills folders and reads each SKILL.md: the
/// threading gate). A failed join is an empty list.
#[tauri::command]
pub(crate) async fn cc_skills(working_dir: Option<String>) -> Vec<SkillEntry> {
    tauri::async_runtime::spawn_blocking(move || cc_skills_blocking(working_dir))
        .await
        .unwrap_or_default()
}

fn cc_skills_blocking(working_dir: Option<String>) -> Vec<SkillEntry> {
    let mut out: Vec<SkillEntry> = Vec::new();
    let mut roots: Vec<(String, PathBuf)> = Vec::new();
    if let Some(dir) = working_dir.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        roots.push(("project".into(), Path::new(dir).join(".claude").join("skills")));
    }
    if let Some(home) = dirs::home_dir() {
        roots.push(("user".into(), home.join(".claude").join("skills")));
    }
    for (scope, root) in roots {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let md = dir.join("SKILL.md");
            if !md.exists() {
                continue;
            }
            let name = dir
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "(unnamed)".into());
            let description = crate::resume::read_first_line_or_frontmatter_desc(&md).unwrap_or_default();
            out.push(SkillEntry {
                name,
                scope: scope.clone(),
                description,
            });
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct AgentDefinitionFile {
    /// the file stem - the fallback name when the frontmatter names none.
    pub file_name: String,
    /// `project` | `user`
    pub scope: String,
    pub path: String,
    /// the whole file: frontmatter + body. Parsed on the frontend, so ONE parser is tested.
    pub raw: String,
}

/// T1770 F17: the subagent DEFINITIONS on this machine (`<project>/.claude/agents/*.md`,
/// `~/.claude/agents/*.md`), read-only like `cc_skills`, each file whole (the frontmatter parser lives
/// once, in the frontend, with its test). Built-in types have no file; the frontend adds them, marked.
/// T1785: async + `spawn_blocking` (it reads directories and files: the threading gate).
#[tauri::command]
pub(crate) async fn cc_agent_definitions(working_dir: Option<String>) -> Vec<AgentDefinitionFile> {
    tauri::async_runtime::spawn_blocking(move || agent_definitions_blocking(working_dir))
        .await
        .unwrap_or_default()
}

fn agent_definitions_blocking(working_dir: Option<String>) -> Vec<AgentDefinitionFile> {
    let mut out: Vec<AgentDefinitionFile> = Vec::new();
    let mut roots: Vec<(String, PathBuf)> = Vec::new();
    if let Some(dir) = working_dir.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        roots.push(("project".into(), Path::new(dir).join(".claude").join("agents")));
    }
    if let Some(home) = dirs::home_dir() {
        roots.push(("user".into(), home.join(".claude").join("agents")));
    }
    for (scope, root) in roots {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            let Ok(raw) = std::fs::read_to_string(&path) else {
                continue;
            };
            out.push(AgentDefinitionFile {
                file_name: path
                    .file_stem()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "(unnamed)".into()),
                scope: scope.clone(),
                path: path.display().to_string(),
                raw,
            });
        }
    }
    out.sort_by(|a, b| a.file_name.cmp(&b.file_name));
    out
}

/// s835: does Claude Code show thinking SUMMARIES inline? `showThinkingSummaries` (settings, any
/// level): true = inline, false / absent = a "Thought for Ns" fold. The launcher follows CC's own
/// switch. Pure over a read chain: most specific first, the first file naming the key decides.
pub(crate) fn pick_show_thinking_summaries(chain: &[(String, Value)]) -> (bool, Option<String>) {
    for (label, doc) in chain {
        if let Some(v) = doc.get("showThinkingSummaries").and_then(|v| v.as_bool()) {
            return (v, Some(label.clone()));
        }
    }
    (false, None)
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ThinkingDisplayState {
    pub show_summaries: bool,
    /// WHICH file decided — `None` = no file named the key, so this is Claude Code's default.
    pub source: Option<String>,
    pub sources_read: Vec<String>,
}

#[tauri::command]
pub(crate) fn cc_thinking_display(working_dir: Option<String>) -> ThinkingDisplayState {
    let mut chain = Vec::new();
    let mut sources_read = Vec::new();
    for path in settings_chain(working_dir.as_deref()) {
        let Some(doc) = read_json(&path) else { continue };
        let label = path.display().to_string();
        sources_read.push(label.clone());
        chain.push((label, doc));
    }
    let (show_summaries, source) = pick_show_thinking_summaries(&chain);
    ThinkingDisplayState {
        show_summaries,
        source,
        sources_read,
    }
}

/// One setting Claude Code is configured with, and WHERE it is set (T1789).
#[derive(Debug, Clone, Serialize)]
pub(crate) struct CcConfigEntry {
    /// Dotted path into the settings document (`permissions.defaultMode`, `env.FOO`).
    pub key: String,
    /// The value, rendered for a read-only row: scalars verbatim, containers summarised.
    pub value: String,
    /// The file it came from — the question this screen answers is "why is it like this?".
    pub source: String,
    /// false when a more specific file already set this key: Claude Code ignores this one.
    pub effective: bool,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct CcConfigState {
    pub entries: Vec<CcConfigEntry>,
    pub sources_read: Vec<String>,
}

/// Flatten a settings document into dotted rows; `permissions` and `hooks` (own tabs) are summarised.
fn flatten_settings(doc: &Value, prefix: &str, out: &mut Vec<(String, String)>) {
    match doc {
        Value::Object(map) => {
            for (k, v) in map {
                let key = if prefix.is_empty() {
                    k.clone()
                } else {
                    format!("{prefix}.{k}")
                };
                let own_tab = prefix.is_empty() && matches!(k.as_str(), "permissions" | "hooks");
                match v {
                    Value::Object(inner) if own_tab => {
                        out.push((key, format!("{} keys — see the {k} tab", inner.len())));
                    }
                    Value::Object(_) => flatten_settings(v, &key, out),
                    Value::Array(items) => {
                        // An array of scalars is readable inline; anything deeper is counted.
                        let scalars: Vec<String> = items
                            .iter()
                            .filter_map(|i| i.as_str().map(str::to_string))
                            .collect();
                        if scalars.len() == items.len() && items.len() <= 6 {
                            out.push((key, scalars.join(", ")));
                        } else {
                            out.push((key, format!("{} entries", items.len())));
                        }
                    }
                    Value::String(s) => out.push((key, s.clone())),
                    Value::Null => out.push((key, "null".into())),
                    other => out.push((key, other.to_string())),
                }
            }
        }
        other => out.push((prefix.to_string(), other.to_string())),
    }
}

/// T1789: what `/config` answers with: CC's OWN settings from its files, with its precedence
/// (project-local, project, user-local, user). Launcher UI for a CC-owned screen, never a pointer to
/// an editor; read-only like the rest of this module.
#[tauri::command]
pub(crate) fn cc_config(working_dir: Option<String>) -> CcConfigState {
    let mut out = CcConfigState {
        entries: Vec::new(),
        sources_read: Vec::new(),
    };
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for path in settings_chain(working_dir.as_deref()) {
        let Some(doc) = read_json(&path) else { continue };
        let label = path.display().to_string();
        out.sources_read.push(label.clone());
        let mut rows = Vec::new();
        flatten_settings(&doc, "", &mut rows);
        for (key, value) in rows {
            // Most specific first: the first file naming a key wins; shadowed copies are SHOWN,
            // marked ("I set it and nothing happened").
            let effective = seen.insert(key.clone());
            out.entries.push(CcConfigEntry {
                key,
                value,
                source: label.clone(),
                effective,
            });
        }
    }
    out.entries
        .sort_by(|a, b| a.key.cmp(&b.key).then(b.effective.cmp(&a.effective)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // s835: CC's own precedence: project local > project > user.
    #[test]
    fn the_most_specific_file_that_names_the_key_decides() {
        let doc = |v: &str| serde_json::from_str::<Value>(v).unwrap();
        let chain = vec![
            (
                "project/.claude/settings.local.json".to_string(),
                doc(r#"{"showThinkingSummaries":true}"#),
            ),
            (
                "home/.claude/settings.json".to_string(),
                doc(r#"{"showThinkingSummaries":false}"#),
            ),
        ];
        let (on, src) = pick_show_thinking_summaries(&chain);
        assert!(on);
        assert_eq!(src.as_deref(), Some("project/.claude/settings.local.json"));
    }

    #[test]
    fn a_file_that_does_not_name_the_key_is_skipped_not_treated_as_false() {
        let doc = |v: &str| serde_json::from_str::<Value>(v).unwrap();
        let chain = vec![
            (
                "project/.claude/settings.json".to_string(),
                doc(r#"{"permissions":{}}"#),
            ),
            (
                "home/.claude/settings.json".to_string(),
                doc(r#"{"showThinkingSummaries":true}"#),
            ),
        ];
        let (on, src) = pick_show_thinking_summaries(&chain);
        assert!(on);
        assert_eq!(src.as_deref(), Some("home/.claude/settings.json"));
    }

    #[test]
    fn nobody_naming_it_means_claude_codes_own_default_and_says_so() {
        let (on, src) = pick_show_thinking_summaries(&[]);
        assert!(!on);
        assert_eq!(src, None, "no file decided — the UI must not claim one did");
    }

    #[test]
    fn a_non_boolean_value_is_ignored_rather_than_coerced() {
        let doc = |v: &str| serde_json::from_str::<Value>(v).unwrap();
        let chain = vec![
            ("a".to_string(), doc(r#"{"showThinkingSummaries":"yes"}"#)),
            ("b".to_string(), doc(r#"{"showThinkingSummaries":true}"#)),
        ];
        assert_eq!(pick_show_thinking_summaries(&chain).1.as_deref(), Some("b"));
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
        assert_eq!(out[0].status, "✔ Connected");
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

    /// Visual audit r2 C4: `claude mcp list` runs in the pane's folder when there is one.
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
        assert!(parse_mcp_list("no colon here").is_empty());
        assert!(parse_mcp_list("name: ").is_empty()); // no status → not a server row
                                                      // A server with no URL still counts: the status is the load-bearing part.
        let one = parse_mcp_list("local-thing: ✔ Connected");
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].url, None);
        assert_eq!(one[0].status, "✔ Connected");
    }

    #[test]
    fn hooks_from_doc_flattens_ccs_shape() {
        let doc = serde_json::json!({
            "hooks": {
                "PreToolUse": [
                    { "matcher": "Bash", "hooks": [ { "type": "command", "command": "guard.sh" } ] }
                ],
                "SessionStart": [
                    { "hooks": [ { "command": "inject.sh" } ] }
                ]
            }
        });
        let out = hooks_from_doc(&doc, "settings.json");
        assert_eq!(out.len(), 2);
        let pre = out.iter().find(|h| h.event == "PreToolUse").expect("PreToolUse");
        assert_eq!(pre.matcher.as_deref(), Some("Bash"));
        assert_eq!(pre.command, "guard.sh");
        let start = out
            .iter()
            .find(|h| h.event == "SessionStart")
            .expect("SessionStart");
        assert_eq!(start.matcher, None);
    }

    #[test]
    fn flatten_settings_reads_scalars_and_summarises_the_tabs_that_exist_elsewhere() {
        let doc = serde_json::json!({
            "model": "claude-opus-5",
            "effortLevel": "high",
            "env": { "FOO": "bar" },
            "permissions": { "allow": ["a", "b"], "defaultMode": "acceptEdits" },
            "awsAuthRefresh": ["one", "two"],
        });
        let mut rows = Vec::new();
        flatten_settings(&doc, "", &mut rows);
        let get = |k: &str| rows.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
        assert_eq!(get("model").as_deref(), Some("claude-opus-5"));
        assert_eq!(get("effortLevel").as_deref(), Some("high"));
        // Nested objects become dotted rows.
        assert_eq!(get("env.FOO").as_deref(), Some("bar"));
        // A short scalar array reads inline.
        assert_eq!(get("awsAuthRefresh").as_deref(), Some("one, two"));
        // `permissions` has its own tab: summarised, never re-printed row by row.
        assert_eq!(
            get("permissions").as_deref(),
            Some("2 keys — see the permissions tab")
        );
        assert!(get("permissions.allow").is_none());
    }

    #[test]
    fn hooks_from_doc_is_tolerant_of_shapes_it_does_not_know() {
        assert!(hooks_from_doc(&serde_json::json!({}), "s").is_empty());
        assert!(hooks_from_doc(&serde_json::json!({ "hooks": [] }), "s").is_empty());
        assert!(hooks_from_doc(&serde_json::json!({ "hooks": { "E": "nope" } }), "s").is_empty());
        // A hook entry without a command is still REPORTED — something is wired to that event and
        // hiding it would understate what runs — but it is labelled, not invented.
        let odd = hooks_from_doc(
            &serde_json::json!({ "hooks": { "E": [ { "hooks": [ {} ] } ] } }),
            "s",
        );
        assert_eq!(odd.len(), 1);
        assert_eq!(odd[0].command, "(no command)");
    }
}
