// Slash-command listing — extracted from lib.rs (god-module split, command module, s278, per
// docs/hub/lib-rs-module-split-plan.md). list_slash_commands enumerates built-in (B270: Claude Code's
// own list for the installed version, from cc_slash_lists) + user
// (~/.claude/commands/*.md) + skill (~/.claude/skills/*/SKILL.md) commands. (B264: the
// expand_slash_command that fed a command's .md to the `-p` transport went with that transport;
// interactive Claude Code resolves its own commands.) `SlashCommand` is slash-only (no cross-module
// sharing). Registered full-path in generate_handler! (slash::list_slash_commands).

use crate::agents::load_agents_config;
use crate::cc_slash_lists::CC_SLASH_LISTS;
use crate::path::resolve_working_dir;
use crate::resume::read_first_line_or_frontmatter_desc;
use serde::Serialize;

/// T328 session 117 fix-batch-4: slash command suggestions popover.
/// Returns built-in commands + user commands z ~/.claude/commands/*.md
/// + skills from ~/.claude/skills/*/SKILL.md (description from frontmatter or first line).
#[derive(Debug, Clone, Serialize)]
pub struct SlashCommand {
    pub name: String, // without the "/" prefix
    pub description: String,
    pub kind: String, // "builtin" | "user" | "skill"
    /// B270: the command this row is an alias of (`review` -> `code-review`), as Claude Code draws
    /// it; the composer acts on the alias as on its command.
    #[serde(rename = "aliasOf", skip_serializing_if = "Option::is_none")]
    pub alias_of: Option<String>,
    /// B270: a command the launcher has always known as a Claude Code TUI command (a name in
    /// LEGACY_BUILTINS); only these get the composer's "no UI of its own" note. A bundled skill or
    /// a command new to the captured list goes to Claude Code silently.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub tui: bool,
}

/// B270 review: off the main thread. A sync command runs on Tauri's main thread, and on a cache
/// miss (right after a Claude Code update, with the new exe being scanned) reading the version
/// spawns `claude --version` - the window froze while it ran. Same pattern as `live_model_catalog`.
#[tauri::command]
pub(crate) async fn list_slash_commands(
    agent_id: Option<String>,
    app: tauri::AppHandle,
) -> Vec<SlashCommand> {
    tauri::async_runtime::spawn_blocking(move || list_slash_commands_blocking(agent_id, &app))
        .await
        .unwrap_or_else(|e| {
            log::warn!("list_slash_commands task: {e}");
            Vec::new()
        })
}

fn list_slash_commands_blocking(agent_id: Option<String>, app: &tauri::AppHandle) -> Vec<SlashCommand> {
    let mut out = Vec::new();

    // B270: Claude Code's own list (built-in commands AND bundled skills such as /code-review) for
    // the installed version, captured from its TUI menu by the cc-update probe; the frozen
    // LEGACY_BUILTINS table is only the last fallback. The version is the one the model catalog
    // already reads and caches per binary (size + mtime), with a time limit on `claude --version`.
    let version = crate::model_catalog::live_catalog_blocking().cc_version;
    out.extend(cc_builtin_commands(version.as_deref(), CC_SLASH_LISTS));

    // Helper: scan a directory for *.md files → user commands. `prefix` is `<plugin>:` for a
    // plugin's commands (B78: Claude Code's own name for them), empty otherwise.
    let scan_commands = |dir: &std::path::Path, kind: &str, prefix: &str, out: &mut Vec<SlashCommand>| {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) != Some("md") {
                    continue;
                }
                let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                let description =
                    read_first_line_or_frontmatter_desc(&path).unwrap_or_else(|| format!("Command: {stem}"));
                out.push(SlashCommand {
                    name: format!("{prefix}{stem}"),
                    description,
                    kind: kind.to_string(),
                    alias_of: None,
                    tui: false,
                });
            }
        }
    };

    // Helper: scan skills directory for <name>/SKILL.md
    let scan_skills = |dir: &std::path::Path, kind: &str, prefix: &str, out: &mut Vec<SlashCommand>| {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                    continue;
                };
                let skill_md = path.join("SKILL.md");
                if !skill_md.exists() {
                    continue;
                }
                let description = read_first_line_or_frontmatter_desc(&skill_md)
                    .unwrap_or_else(|| format!("Skill: {name}"));
                out.push(SlashCommand {
                    name: format!("{prefix}{name}"),
                    description,
                    kind: kind.to_string(),
                    alias_of: None,
                    tui: false,
                });
            }
        }
    };

    let project = agent_id.as_ref().and_then(|aid| {
        let agents = load_agents_config(app).ok()?;
        let agent = agents.iter().find(|a| &a.id == aid)?;
        Some(resolve_working_dir(&agent.working_dir))
    });

    // User-global: ~/.claude/commands/*.md + ~/.claude/skills/*/SKILL.md
    if let Some(home) = dirs::home_dir() {
        scan_commands(&home.join(".claude").join("commands"), "user", "", &mut out);
        scan_skills(&home.join(".claude").join("skills"), "skill", "", &mut out);

        // B78 (owner report 2026-10-06): the plugins THIS session has, not every folder in the
        // cache. The cache keeps old versions (`.orphaned_at`) and plugins installed for other
        // projects; the menu offered a plugin's `/setup` minutes before it was installed for the
        // project, and Claude Code answered "Unknown command". Each plugin may carry
        // skills/<name>/SKILL.md + commands/*.md + extensions/<ext>/{skills,commands}.
        let claude = home.join(".claude");
        let read_json = |p: std::path::PathBuf| {
            std::fs::read_to_string(p)
                .ok()
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        };
        let installed = read_json(claude.join("plugins").join("installed_plugins.json"));
        // Claude Code's precedence: local over project over user.
        let layers = [
            project
                .as_ref()
                .and_then(|p| read_json(p.join(".claude").join("settings.local.json"))),
            project
                .as_ref()
                .and_then(|p| read_json(p.join(".claude").join("settings.json"))),
            read_json(claude.join("settings.json")),
        ];
        for (plugin, root) in session_plugins(installed.as_ref(), project.as_deref(), &layers) {
            let prefix = format!("{plugin}:");
            scan_skills(&root.join("skills"), "plugin-skill", &prefix, &mut out);
            scan_commands(&root.join("commands"), "plugin-cmd", &prefix, &mut out);
            if let Ok(ext_dir) = std::fs::read_dir(root.join("extensions")) {
                for ext in ext_dir.flatten() {
                    let ext_path = ext.path();
                    if !ext_path.is_dir() {
                        continue;
                    }
                    scan_skills(&ext_path.join("skills"), "plugin-skill", &prefix, &mut out);
                    scan_commands(&ext_path.join("commands"), "plugin-cmd", &prefix, &mut out);
                }
            }
        }
    }

    // Agent-local: <agent_cwd>/.claude/commands/*.md + <agent_cwd>/.claude/skills/*/SKILL.md
    // Per-agent activation - we do not filter duplicates (the names usually differ anyway).
    if let Some(cwd) = &project {
        scan_commands(&cwd.join(".claude").join("commands"), "agent-cmd", "", &mut out);
        scan_skills(&cwd.join(".claude").join("skills"), "agent-skill", "", &mut out);
    }

    // B611: what Claude Code's own `initialize` lists for this folder and the capture above lacks
    // (a union: the probe never removes a row). A miss starts a probe; the next open has its rows.
    if let (Some(cwd), Some(v)) = (&project, version.as_deref()) {
        if let Some(probed) = crate::cc_probe::cached_commands(cwd, v) {
            out = union_probed(out, probed);
        }
    }

    dedupe_slash_commands(out)
}

/// B611: the probed commands not already listed, as Claude Code commands (sent to it as typed).
pub(crate) fn union_probed(
    mut out: Vec<SlashCommand>,
    probed: Vec<crate::cc_probe::ProbeCommand>,
) -> Vec<SlashCommand> {
    let known: std::collections::HashSet<String> = out.iter().map(|c| c.name.clone()).collect();
    for p in probed {
        // not for an interactive session: internal rows (`__remote-workflow`) and the ones Claude Code
        // itself marks "(server-launched sessions only)" / "(workflow_launch event sessions only)"
        let internal = p.name.starts_with("__") || p.description.trim_end().ends_with("sessions only)");
        if p.name.is_empty() || internal || known.contains(&p.name) {
            continue;
        }
        out.push(SlashCommand {
            name: p.name,
            description: p.description,
            kind: "builtin".into(),
            alias_of: None,
            tui: false,
        });
    }
    out
}

/// T328 fix-batch-14: the hand-kept built-in table, ported from the claude TUI source long ago.
/// B270: used only when no captured list fits the installed Claude Code (one older than every
/// list in `CC_SLASH_LISTS`); it never knew the bundled skills.
const LEGACY_BUILTINS: &[(&str, &str)] = &[
    ("add-dir", "Add directory to context"),
    ("advisor", "Toggle advisor mode"),
    ("agents", "Manage subagents"),
    ("ant-trace", "Anthropic trace logging"),
    ("autofix-pr", "Auto-fix PR comments"),
    ("backfill-sessions", "Backfill session history"),
    ("branch", "Switch git branch"),
    ("break-cache", "Force cache invalidation"),
    ("bridge", "Bridge runner control"),
    ("bridge-kick", "Kick bridge connection"),
    ("brief", "Show brief summary"),
    ("btw", "Inject 'btw' aside"),
    ("bughunter", "Run bug hunter mode"),
    ("chrome", "Chrome integration"),
    ("clear", "Clear conversation history (restarts session)"),
    ("color", "Change UI color theme"),
    ("commit", "Make a git commit"),
    ("commit-push-pr", "Commit + push + open PR"),
    ("compact", "Compact by summarizing earlier messages"),
    ("config", "Show or edit configuration"),
    ("context", "Show context window usage"),
    ("copy", "Copy last response to clipboard"),
    ("cost", "Show usage and cost stats"),
    ("ctx_viz", "Visualize context"),
    ("debug-tool-call", "Debug a tool call"),
    ("desktop", "Open in desktop app"),
    ("diff", "Show diff"),
    ("doctor", "Run health diagnostics"),
    ("effort", "Change reasoning effort level"),
    ("env", "Show environment vars"),
    ("exit", "Exit current session"),
    ("export", "Export conversation"),
    ("extra-usage", "Show extra usage details"),
    ("fast", "Toggle fast mode"),
    ("feedback", "Submit feedback"),
    ("files", "Show files changed"),
    ("good-claude", "Approve session quality"),
    ("heapdump", "Generate heap dump"),
    ("help", "Show help and available commands"),
    ("hooks", "Manage Claude Code hooks"),
    ("ide", "IDE integration toggle"),
    ("init", "Initialize CLAUDE.md for project"),
    ("init-verifiers", "Initialize verifiers"),
    ("insights", "Show usage insights report"),
    ("install", "Install plugin/extension"),
    ("install-github-app", "Install GitHub app"),
    ("install-slack-app", "Install Slack app"),
    ("issue", "Create GitHub issue"),
    ("keybindings", "Show/edit keybindings"),
    ("login", "Log in to Anthropic"),
    ("logout", "Log out of Anthropic"),
    ("mcp", "MCP server management"),
    ("memory", "Edit CLAUDE.md memory file"),
    ("mobile", "Open mobile companion"),
    ("mock-limits", "Mock rate limits (debug)"),
    ("model", "Change active model"),
    ("oauth-refresh", "Refresh OAuth token"),
    ("onboarding", "Run onboarding flow"),
    ("output-style", "Change output style"),
    ("passes", "Show review passes"),
    ("perf-issue", "Report performance issue"),
    ("permissions", "Manage tool permissions"),
    ("plan", "Enter plan mode (no edits/commands)"),
    ("plugin", "Plugin management"),
    ("pr_comments", "Show PR comments"),
    ("privacy-settings", "Privacy settings"),
    ("rate-limit-options", "Rate limit options"),
    ("release-notes", "Show release notes"),
    ("reload-plugins", "Reload plugins"),
    ("remote-env", "Remote env vars"),
    ("remote-setup", "Remote setup"),
    ("rename", "Rename session"),
    ("reset-limits", "Reset usage limits"),
    ("resume", "Resume a previous session"),
    ("review", "Review pending pull request"),
    ("rewind", "Rewind to earlier message"),
    ("sandbox-toggle", "Toggle sandbox mode"),
    ("security-review", "Run security review"),
    ("session", "Session management"),
    ("share", "Share session"),
    ("skills", "Skills management"),
    ("stats", "Show statistics"),
    ("status", "Show session status"),
    ("statusline", "Configure statusline"),
    ("stickers", "Stickers (easter egg)"),
    ("summary", "Generate summary"),
    ("tag", "Tag session"),
    ("tasks", "Show running tasks"),
    ("teleport", "Teleport context"),
    ("terminalSetup", "Terminal setup"),
    ("theme", "Change theme"),
    ("thinkback", "Show thinking history"),
    ("thinkback-play", "Replay thinking"),
    ("ultraplan", "Multi-step plan"),
    ("upgrade", "Upgrade plan/subscription"),
    ("usage", "Show usage stats"),
    ("validate", "Validate config/setup"),
    ("version", "Show version"),
    ("vim", "Toggle vim mode"),
    ("voice", "Voice input"),
];

/// One row of a captured list (`src/generated/cc-slash-commands.<version>.json`).
#[derive(serde::Deserialize)]
struct CapturedCommand {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    aliases: Vec<String>,
}

#[derive(serde::Deserialize)]
struct CapturedList {
    commands: Vec<CapturedCommand>,
}

fn version_key(v: &str) -> Option<(u64, u64, u64)> {
    let mut it = v.trim().split('.').map(|p| p.parse::<u64>().ok());
    Some((it.next()??, it.next()??, it.next()??))
}

/// B270 - Claude Code's built-in commands and bundled skills for `version`: the list captured for
/// that version, else the nearest older one; an install older than every capture takes the oldest
/// capture, and an unknown version (no `claude` found) the newest - any capture is closer to a real
/// install than the frozen table, which is left for no data or a list that does not parse. An
/// alias Claude Code draws next to a row (`/code-review (review)`) becomes a row of its own
/// (`alias_of`), so typing it finds the command. Pure, so the chain is unit-testable.
pub(crate) fn cc_builtin_commands(version: Option<&str>, lists: &[(&str, &str)]) -> Vec<SlashCommand> {
    let mut candidates: Vec<((u64, u64, u64), &str)> = lists
        .iter()
        .filter_map(|(v, json)| Some((version_key(v)?, *json)))
        .collect();
    candidates.sort_by_key(|(k, _)| *k);
    let chosen = match version.and_then(version_key) {
        Some(want) => candidates
            .iter()
            .rev()
            .find(|(k, _)| *k <= want)
            .or(candidates.first()),
        None => candidates.last(),
    };
    let parsed = chosen.and_then(|(_, json)| serde_json::from_str::<CapturedList>(json).ok());
    let Some(list) = parsed else {
        return LEGACY_BUILTINS
            .iter()
            .map(|(name, desc)| SlashCommand {
                name: name.to_string(),
                description: desc.to_string(),
                kind: "builtin".to_string(),
                alias_of: None,
                tui: true,
            })
            .collect();
    };
    let mut out = Vec::new();
    let tui = |n: &str| LEGACY_BUILTINS.iter().any(|(l, _)| *l == n);
    for c in list.commands {
        for alias in &c.aliases {
            out.push(SlashCommand {
                name: alias.clone(),
                description: format!("(alias of /{}) {}", c.name, c.description),
                kind: "builtin".to_string(),
                alias_of: Some(c.name.clone()),
                tui: tui(&c.name),
            });
        }
        out.push(SlashCommand {
            tui: tui(&c.name),
            name: c.name,
            description: c.description,
            kind: "builtin".to_string(),
            alias_of: None,
        });
    }
    out
}

/// B78 - the plugins a session in `project` has: `(plugin name, install folder)`. Read from
/// Claude Code's `installed_plugins.json` (v2: `{"plugins": {"<name>@<marketplace>": [{scope,
/// projectPath?, installPath}]}}`): a `user` install counts everywhere, a `project` / `local` one
/// only in its own project, and only the recorded `installPath` (one version, never an orphaned
/// one). `layers` are the settings files in precedence order (local, project, user); the first
/// that names the plugin in `enabledPlugins` decides, and a plugin no layer names stays enabled
/// (an install writes no entry for a user-scope plugin). Pure, so the rules are testable.
pub(crate) fn session_plugins(
    installed: Option<&serde_json::Value>,
    project: Option<&std::path::Path>,
    layers: &[Option<serde_json::Value>],
) -> Vec<(String, std::path::PathBuf)> {
    let norm = |p: &str| {
        let s = p.replace('/', "\\");
        let s = s.trim_end_matches('\\');
        if cfg!(windows) {
            s.to_lowercase()
        } else {
            s.replace('\\', "/")
        }
    };
    let here = project.map(|p| norm(&p.to_string_lossy()));
    let mut out: Vec<(String, std::path::PathBuf)> = Vec::new();
    let Some(plugins) = installed
        .and_then(|v| v.get("plugins"))
        .and_then(|v| v.as_object())
    else {
        return out;
    };
    for (key, entries) in plugins {
        let enabled = layers
            .iter()
            .flatten()
            .find_map(|l| {
                l.get("enabledPlugins")
                    .and_then(|e| e.get(key))
                    .and_then(|v| v.as_bool())
            })
            .unwrap_or(true);
        if !enabled {
            continue;
        }
        let name = key.split('@').next().unwrap_or(key).to_string();
        let entry = entries.as_array().into_iter().flatten().find(|e| {
            match e.get("scope").and_then(|s| s.as_str()) {
                Some("user") => true,
                Some("project") | Some("local") => {
                    let at = e.get("projectPath").and_then(|p| p.as_str()).map(norm);
                    at.is_some() && at == here
                }
                _ => false,
            }
        });
        if let Some(path) = entry.and_then(|e| e.get("installPath")).and_then(|p| p.as_str()) {
            if !out.iter().any(|(n, _)| n == &name) {
                out.push((name, std::path::PathBuf::from(path)));
            }
        }
    }
    out
}

/// Dedupe slash commands by name with a fixed source precedence — builtins win, then agent-local
/// (cmd, skill), then user-global (cmd, skill), then plugin (cmd, skill). Within a source, sorted by
/// name. Pure (no IO) so the precedence contract is unit-testable independent of the directory scans
/// (the "export + test pure helpers" pattern). A collision (e.g. a user command named like a builtin)
/// keeps the higher-precedence one — no duplicate entries in the popover.
pub(crate) fn dedupe_slash_commands(mut out: Vec<SlashCommand>) -> Vec<SlashCommand> {
    let mut seen = std::collections::HashSet::new();
    out.sort_by(|a, b| {
        let order = |k: &str| match k {
            "builtin" => 0,
            "agent-cmd" => 1,
            "agent-skill" => 2,
            "user" => 3,
            "skill" => 4,
            "plugin-cmd" => 5,
            "plugin-skill" => 6,
            _ => 7,
        };
        order(&a.kind).cmp(&order(&b.kind)).then(a.name.cmp(&b.name))
    });
    out.retain(|c| seen.insert(c.name.clone()));

    out
}

#[cfg(test)]
mod tests {
    use super::{cc_builtin_commands, dedupe_slash_commands, SlashCommand};

    // B270 (owner 2026-10-21: "what does /code-review do? I do not see it in the skill hints"):
    // Claude Code's bundled skills were in neither the hand table nor any folder on disk.
    #[test]
    fn b270_the_captured_list_holds_the_bundled_skills() {
        let out = cc_builtin_commands(Some("2.1.308"), crate::cc_slash_lists::CC_SLASH_LISTS);
        let find = |n: &str| out.iter().find(|c| c.name == n);
        let review = find("code-review").expect("code-review from the 2.1.308 capture");
        assert_eq!(review.kind, "builtin");
        assert_eq!(
            review.description,
            "Review the current diff or a PR for bugs and cleanups"
        );
        for n in [
            "simplify",
            "schedule",
            "batch",
            "loop",
            "debug",
            "security-review",
            "claude-api",
            "update-config",
        ] {
            assert!(find(n).is_some(), "{n} missing from the 2.1.308 list");
        }
        let alias = find("review").expect("the alias Claude Code draws as /code-review (review)");
        assert!(alias.description.starts_with("(alias of /code-review) "));
        // review fix: the composer resolves an alias to its command, and only the commands the
        // launcher always knew as TUI commands get its "no UI of its own" note
        assert_eq!(alias.alias_of.as_deref(), Some("code-review"));
        assert!(
            !review.tui && !alias.tui,
            "a bundled skill goes to Claude Code silently"
        );
        let reset = find("reset").expect("/clear's alias");
        assert_eq!(reset.alias_of.as_deref(), Some("clear"));
        assert!(reset.tui && find("clear").unwrap().tui);
        assert!(
            out.iter().all(|c| !c.name.contains(':')),
            "no plugin row in Claude Code's own list"
        );
    }

    const OLD: &str = r#"{"commands":[{"name":"old-cmd","description":"from 2.1.300"}]}"#;
    const NEW: &str = r#"{"commands":[{"name":"new-cmd","description":"from 2.1.310","aliases":["nc"]}]}"#;
    fn names_of(v: &[SlashCommand]) -> Vec<&str> {
        v.iter().map(|c| c.name.as_str()).collect()
    }

    #[test]
    fn b270_the_installed_version_or_the_nearest_older_list_then_the_frozen_table() {
        let lists: &[(&str, &str)] = &[("2.1.310", NEW), ("2.1.300", OLD)];
        assert_eq!(
            names_of(&cc_builtin_commands(Some("2.1.310"), lists)),
            vec!["nc", "new-cmd"]
        );
        // between two captures: the older one, never a newer version's commands
        assert_eq!(
            names_of(&cc_builtin_commands(Some("2.1.305"), lists)),
            vec!["old-cmd"]
        );
        // numeric order: 2.1.1000 is newer than 2.1.310
        assert_eq!(
            names_of(&cc_builtin_commands(Some("2.1.1000"), lists)),
            vec!["nc", "new-cmd"]
        );
        // older than every capture: the oldest capture, never the stale frozen table
        assert_eq!(
            names_of(&cc_builtin_commands(Some("2.1.200"), lists)),
            vec!["old-cmd"]
        );
        // no data at all: the frozen table
        assert!(cc_builtin_commands(Some("2.1.200"), &[])
            .iter()
            .any(|c| c.name == "compact"));
        // no claude found: the newest capture
        assert_eq!(names_of(&cc_builtin_commands(None, lists)), vec!["nc", "new-cmd"]);
        // a list that does not parse falls back too
        assert!(cc_builtin_commands(Some("2.1.300"), &[("2.1.300", "{")])
            .iter()
            .any(|c| c.name == "compact"));
    }

    #[test]
    fn b270_the_frozen_table_is_english() {
        let legacy = cc_builtin_commands(Some("0.0.1"), &[]);
        for c in &legacy {
            assert!(
                !c.description.contains(" do ") && !c.description.contains(" z "),
                "{}: {}",
                c.name,
                c.description
            );
        }
    }

    #[test]
    fn b270_a_user_skill_named_like_a_bundled_one_keeps_the_builtin_precedence() {
        let mut all = cc_builtin_commands(Some("2.1.308"), crate::cc_slash_lists::CC_SLASH_LISTS);
        all.push(SlashCommand {
            name: "code-review".into(),
            description: "my own review".into(),
            kind: "skill".into(),
            alias_of: None,
            tui: false,
        });
        all.push(cmd("my-tool", "skill"));
        let out = dedupe_slash_commands(all);
        let reviews: Vec<_> = out.iter().filter(|c| c.name == "code-review").collect();
        assert_eq!(reviews.len(), 1);
        assert_eq!(reviews[0].kind, "builtin");
        assert!(out.iter().any(|c| c.name == "my-tool" && c.kind == "skill"));
    }

    fn cmd(name: &str, kind: &str) -> SlashCommand {
        SlashCommand {
            name: name.into(),
            description: String::new(),
            kind: kind.into(),
            alias_of: None,
            tui: false,
        }
    }

    #[test]
    fn builtin_wins_over_user_on_name_collision() {
        let out = dedupe_slash_commands(vec![cmd("agents", "user"), cmd("agents", "builtin")]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].kind, "builtin");
    }

    #[test]
    fn precedence_agent_over_user_over_plugin() {
        let out = dedupe_slash_commands(vec![
            cmd("x", "plugin-cmd"),
            cmd("x", "user"),
            cmd("x", "agent-cmd"),
        ]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].kind, "agent-cmd");
    }

    #[test]
    fn distinct_names_all_kept_and_name_sorted_within_source() {
        let out = dedupe_slash_commands(vec![
            cmd("zeta", "builtin"),
            cmd("alpha", "builtin"),
            cmd("mid", "user"),
        ]);
        assert_eq!(
            out.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
            vec!["alpha", "zeta", "mid"]
        );
    }

    // B78: the menu offered a plugin's `/setup` in a project the plugin was not installed for yet.
    fn installed() -> serde_json::Value {
        serde_json::json!({
            "version": 2,
            "plugins": {
                "lsp@official": [{ "scope": "user", "installPath": "/c/lsp/1.0.0" }],
                "kit@market": [
                    { "scope": "project", "projectPath": "/w/alpha", "installPath": "/c/kit/0.2.13" },
                    { "scope": "project", "projectPath": "/w/beta", "installPath": "/c/kit/0.2.13" }
                ],
                "game@market": [{ "scope": "local", "projectPath": "/w/gamma", "installPath": "/c/game/0.1.8" }]
            }
        })
    }

    fn names(v: Vec<(String, std::path::PathBuf)>) -> Vec<String> {
        let mut n: Vec<String> = v.into_iter().map(|(n, _)| n).collect();
        n.sort();
        n
    }

    #[test]
    fn b78_a_project_install_counts_only_in_its_project() {
        let none: [Option<serde_json::Value>; 0] = [];
        let gamma = super::session_plugins(Some(&installed()), Some(std::path::Path::new("/w/gamma")), &none);
        assert_eq!(
            names(gamma),
            vec!["game", "lsp"],
            "kit is installed for alpha and beta, not gamma"
        );
        let alpha =
            super::session_plugins(Some(&installed()), Some(std::path::Path::new("/w/alpha/")), &none);
        assert_eq!(names(alpha), vec!["kit", "lsp"]);
        let nowhere = super::session_plugins(Some(&installed()), None, &none);
        assert_eq!(names(nowhere), vec!["lsp"]);
    }

    #[test]
    fn b78_the_recorded_install_path_only_never_an_old_version() {
        let none: [Option<serde_json::Value>; 0] = [];
        let alpha = super::session_plugins(Some(&installed()), Some(std::path::Path::new("/w/alpha")), &none);
        let kit = alpha.iter().find(|(n, _)| n == "kit").unwrap();
        assert_eq!(kit.1, std::path::PathBuf::from("/c/kit/0.2.13"));
    }

    #[test]
    fn b78_enabled_plugins_local_over_project_over_user() {
        let p = Some(std::path::Path::new("/w/alpha"));
        let off = |k: &str, v: bool| Some(serde_json::json!({ "enabledPlugins": { k: v } }));
        // The user turned kit off, the project turned it back on: the project wins.
        let on = super::session_plugins(
            Some(&installed()),
            p,
            &[None, off("kit@market", true), off("kit@market", false)],
        );
        assert_eq!(names(on), vec!["kit", "lsp"]);
        // Local settings turn it off.
        let local_off = super::session_plugins(
            Some(&installed()),
            p,
            &[off("kit@market", false), off("kit@market", true), None],
        );
        assert_eq!(names(local_off), vec!["lsp"]);
    }

    #[test]
    fn b78_no_installed_file_no_plugins() {
        assert!(super::session_plugins(None, None, &[]).is_empty());
    }

    #[test]
    fn empty_input_yields_empty() {
        assert!(dedupe_slash_commands(vec![]).is_empty());
    }

    #[test]
    fn unknown_kind_sorts_last_and_loses_to_known() {
        let out = dedupe_slash_commands(vec![cmd("y", "mystery"), cmd("y", "skill")]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].kind, "skill");
    }
}
