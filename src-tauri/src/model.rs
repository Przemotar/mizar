// Model / CLI-arg resolution (s276), pure: UI model ids -> `--model` values, `--effort` /
// `--fallback-model` precedence and permission flags. The tests guard
// the two silent-drop regressions that lived here (`--model` T320, `--effort` T630).
//
// s829 (T1645): the effort levels come from the generated manifest (`src/generated/`, extracted
// from the installed binary, drift-gated), not a hand-copied enum that silently dropped unknown
// values. `include_str!` makes a missing or malformed manifest fail the BUILD. Policy: `pin` (no
// runtime API exposes the enum). s847: the path is generated, since the name carries the CC version.
use crate::cc_capabilities_manifest::CC_CAPABILITIES_JSON;

/// Allowed CLI `--effort` values, from the generated capability manifest (never hand-typed).
pub(crate) fn effort_allowed() -> &'static [String] {
    use std::sync::OnceLock;
    static LEVELS: OnceLock<Vec<String>> = OnceLock::new();
    LEVELS.get_or_init(|| {
        let parsed: serde_json::Value = serde_json::from_str(CC_CAPABILITIES_JSON)
            .expect("cc-capabilities.json is generated and committed — malformed means a bad commit");
        let levels: Vec<String> = parsed
            .get("entries")
            .and_then(|e| e.get("effortLevels"))
            .and_then(|e| e.get("value"))
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        // An EMPTY list would silently drop every `--effort`, i.e. exactly the failure the manifest
        // exists to end. Refuse to run on a manifest that says nothing.
        assert!(
            !levels.is_empty(),
            "cc-capabilities.json carries no effortLevels — regenerate it (node scripts/cc-capabilities.mjs)"
        );
        levels
    })
}

/// The effort levels Claude Code's own registry lists for a model; `None` when it does not know
/// the model, which means "do not scope", never "reject" (an unknown model keeps every level).
/// `Some(vec![])` = the model has no `effort` capability.
pub(crate) fn model_effort_levels(cli_model: Option<&str>) -> Option<Vec<String>> {
    let row = registry_row(cli_model)?;
    let caps = row_capabilities(&row);
    if !caps.contains(&"effort") {
        return Some(Vec::new());
    }
    Some(
        effort_allowed()
            .iter()
            .filter(|l| match l.as_str() {
                "xhigh" => caps.contains(&"xhigh_effort"),
                "max" => caps.contains(&"max_effort"),
                _ => true,
            })
            .cloned()
            .collect(),
    )
}

/// The effort CC applies to a model when no settings source names one: the registry's
/// `defaultEffort` (T1803: `medium` for Opus 5.5, `high` for most others on 2.1.280). `None` if unknown.
pub(crate) fn model_default_effort(cli_model: Option<&str>) -> Option<String> {
    let row = registry_row(cli_model)?;
    if !row_capabilities(&row).contains(&"effort") {
        return None;
    }
    let level = row.get("defaultEffort")?.as_str()?.to_string();
    effort_allowed().contains(&level).then_some(level)
}

fn row_capabilities(row: &serde_json::Value) -> Vec<&str> {
    row.get("capabilities")
        .and_then(|c| c.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str()).collect())
        .unwrap_or_default()
}

/// Claude Code's own registry row for a model id: an exact match, or a dated snapshot of it.
fn registry_row(cli_model: Option<&str>) -> Option<serde_json::Value> {
    let want = cli_model?.trim().to_ascii_lowercase();
    let want = want.strip_suffix("[1m]").unwrap_or(&want).trim();
    let want = want.strip_prefix("claude-").unwrap_or(want);
    if want.is_empty() || want == "auto" {
        return None;
    }
    // T1810: the catalog read from the installed binary first (a model shipped after the manifest
    // is scoped too); the committed manifest is the fallback.
    let rows = match crate::model_catalog::cached_rows() {
        Some(live) => live,
        None => {
            let parsed: serde_json::Value = serde_json::from_str(CC_CAPABILITIES_JSON)
                .expect("cc-capabilities is generated and committed — malformed means a bad commit");
            parsed
                .get("entries")?
                .get("modelCapabilities")?
                .get("value")?
                .as_array()?
                .clone()
        }
    };
    // A dated snapshot ("opus-5-20260101") belongs to its base model only when the suffix is a
    // DATE: a plain prefix rule made `mythos-5-1` resolve to `mythos-5`, a different model.
    let base = want
        .rsplit_once('-')
        .filter(|(_, tail)| tail.len() == 8 && tail.chars().all(|c| c.is_ascii_digit()))
        .map(|(head, _)| head);
    rows.iter()
        .find(|row| {
            let id = row.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let id = id.strip_prefix("claude-").unwrap_or(id);
            !id.is_empty() && (want == id || base == Some(id))
        })
        .cloned()
}

// s790: no model allow-list. The list had drifted: `opus-5` was refused and `--model` dropped, so
// sessions ran the CLI default while every surface showed Opus 5. Claude Code keeps no local model
// manifest either (aliases resolve server-side), so the name is carried through and the CLI is the
// authority: a bad name fails loudly in the pane. `src/lib/model-id.ts` mirrors this.

/// Map a UI model id to a `--model` value, or None (omit `--model`, CLI default). The CLI takes
/// bare `opus`/`sonnet`/`haiku`/`fable` or full `claude-*` names:
///   - strip a trailing `[1m]` hint
///   - keep bare aliases and `claude-*` names as-is
///   - otherwise prepend `claude-` (`opus-4-8` → `claude-opus-4-8`)
pub(crate) fn to_cli_model(id: &str) -> Option<String> {
    let mut s = id.trim();
    if let Some(stripped) = s.strip_suffix("[1m]") {
        s = stripped.trim();
    }
    if s.is_empty() {
        return None;
    }
    // s382: "auto" = omit --model; the CLI / settings default decides.
    if s.eq_ignore_ascii_case("auto") {
        return None;
    }
    // The bare aliases the CLI accepts (`claude --help`); s811: "fable" was missing and became the
    // rejected "claude-fable". Mirror: src/lib/model-id.ts.
    let candidate = if s.starts_with("claude-") || matches!(s, "opus" | "sonnet" | "haiku" | "fable") {
        s.to_string()
    } else {
        format!("claude-{s}")
    };
    Some(candidate)
}

/// The `--model` a spawn passes: the per-tab override, else the agent default, mapped by
/// `to_cli_model` (None = omit). T320: the silent `--model` drop lived here, untested.
pub(crate) fn resolve_cli_model(overrides_model: Option<&str>, agent_default: &str) -> Option<String> {
    to_cli_model(overrides_model.unwrap_or(agent_default))
}

/// The `--effort` a spawn passes: the per-tab override, else the agent default. `"auto"` / empty ->
/// None (omit; the CLI default). Validated against the generated manifest, so an unknown value is
/// dropped, never a CLI error. T630: the picker was a silent no-op on both spawn paths.
///
/// s847 (T1645): `cli_model` scopes it to the levels the registry says the model HAS (on 2.1.278,
/// 10 of 19 models have no `effort`, e.g. `claude-haiku-4-5`); a level it cannot run costs a silent
/// retry. A model the registry does not know is never narrowed.
pub(crate) fn resolve_cli_effort(
    overrides_effort: Option<&str>,
    agent_default: &str,
    cli_model: Option<&str>,
) -> Option<String> {
    let v = overrides_effort.unwrap_or(agent_default).trim();
    if v.is_empty() || v == "auto" {
        return None;
    }
    if let Some(levels) = model_effort_levels(cli_model) {
        if !levels.iter().any(|l| l == v) {
            log::info!(
                "resolve_cli_effort: model {:?} does not offer '{v}' (Claude Code lists {levels:?}) \
                 — omitting --effort",
                cli_model.unwrap_or("?")
            );
            return None;
        }
    }
    if effort_allowed().iter().any(|a| a == v) {
        Some(v.to_string())
    } else {
        log::warn!(
            "resolve_cli_effort: '{v}' is not a level the installed Claude Code accepts \
             (manifest: {:?}) — omitting --effort",
            effort_allowed()
        );
        None
    }
}

/// The `--fallback-model` (T637): per-tab override, else the agent default; None / empty -> omit.
/// Mapped through `to_cli_model` like `--model`. On an overloaded primary, claude retries on it.
pub(crate) fn resolve_cli_fallback_model(
    overrides_fallback: Option<&str>,
    agent_default: Option<&str>,
) -> Option<String> {
    // An empty override = no override (fall through to the agent default); `.or()` alone would
    // let a cleared Some("") mask it.
    let nonempty = |s: &Option<&str>| s.map(str::trim).filter(|t| !t.is_empty()).map(str::to_string);
    let pick = nonempty(&overrides_fallback).or_else(|| nonempty(&agent_default))?;
    to_cli_model(&pick)
}

/// The UI permission setting -> `claude` flag(s), used by the PTY spawn:
///   "on" / "bypassPermissions" → `--dangerously-skip-permissions`
///   "off" / ""                 → (no flag — claude asks per its own default)
///   anything else              → `--permission-mode <value>`
pub(crate) fn permission_args(permission: &str) -> Vec<String> {
    if permission == "bypassPermissions" || permission == "on" {
        vec!["--dangerously-skip-permissions".into()]
    } else if permission == "off" || permission.is_empty() {
        Vec::new()
    } else {
        vec!["--permission-mode".into(), permission.into()]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn to_cli_model_maps_ui_ids() {
        // Short UI ids → full CLI names.
        assert_eq!(to_cli_model("opus-4-8").as_deref(), Some("claude-opus-4-8"));
        assert_eq!(to_cli_model("opus-4-7").as_deref(), Some("claude-opus-4-7"));
        assert_eq!(to_cli_model("sonnet-4-6").as_deref(), Some("claude-sonnet-4-6"));
        assert_eq!(to_cli_model("haiku-4-5").as_deref(), Some("claude-haiku-4-5"));
        // [1m] context hint is stripped before mapping.
        assert_eq!(to_cli_model("opus-4-8[1m]").as_deref(), Some("claude-opus-4-8"));
        // Bare aliases + full names pass through.
        assert_eq!(to_cli_model("opus").as_deref(), Some("opus"));
        // s811: "fable" is a real CLI alias; it was prefixed to the rejected "claude-fable".
        assert_eq!(to_cli_model("fable").as_deref(), Some("fable"));
        assert_eq!(
            to_cli_model("claude-opus-4-8").as_deref(),
            Some("claude-opus-4-8")
        );
        // s790: an unrecognised id is carried through, so the CLI refuses it LOUDLY in the pane
        // instead of `--model` being dropped and another model running silently.
        assert_eq!(to_cli_model("gpt-5").as_deref(), Some("claude-gpt-5"));
        // Empty stays the one honest None: there is no name to pass on.
        assert_eq!(to_cli_model(""), None);
        // A model that does not exist YET: spawnable the day it ships, refused loudly if wrong.
        assert_eq!(to_cli_model("opus-9-9").as_deref(), Some("claude-opus-9-9"));
    }

    #[test]
    fn resolve_cli_model_precedence() {
        // T320 regression guard: the override wins over the agent default.
        assert_eq!(
            resolve_cli_model(Some("opus-4-8"), "sonnet-4-6").as_deref(),
            Some("claude-opus-4-8"),
        );
        // No override → agent default is used.
        assert_eq!(
            resolve_cli_model(None, "opus-4-8").as_deref(),
            Some("claude-opus-4-8"),
        );
        // Short bare alias as the agent default passes through.
        assert_eq!(resolve_cli_model(None, "opus").as_deref(), Some("opus"));
        // `[1m]` context hint on the override is stripped before mapping.
        assert_eq!(
            resolve_cli_model(Some("opus-4-8[1m]"), "opus").as_deref(),
            Some("claude-opus-4-8"),
        );
        // s790: an unknown override is passed through, not dropped (see to_cli_model).
        assert_eq!(
            resolve_cli_model(Some("gpt-5"), "opus-4-8").as_deref(),
            Some("claude-gpt-5")
        );
    }

    #[test]
    fn resolve_cli_effort_precedence() {
        // T630 regression guard (the effort picker was a no-op): the override wins.
        assert_eq!(
            resolve_cli_effort(Some("xhigh"), "high", None).as_deref(),
            Some("xhigh")
        );
        // No override → agent default is used.
        assert_eq!(resolve_cli_effort(None, "high", None).as_deref(), Some("high"));
        // "auto" (either layer) → None → omit the flag, CLI default (high on 4.8).
        assert_eq!(resolve_cli_effort(Some("auto"), "high", None), None);
        assert_eq!(resolve_cli_effort(None, "auto", None), None);
        // Empty → None.
        assert_eq!(resolve_cli_effort(None, "", None), None);
        // Unknown value → None → caller omits `--effort` (never a CLI error).
        assert_eq!(resolve_cli_effort(Some("turbo"), "high", None), None);
        // Every level the manifest carries passes through.
        for lvl in ["low", "medium", "high", "xhigh", "max"] {
            assert_eq!(resolve_cli_effort(Some(lvl), "auto", None).as_deref(), Some(lvl));
        }
    }

    #[test]
    fn effort_is_scoped_to_the_models_own_capabilities() {
        // T1645, against the GENERATED registry (CC 2.1.278).
        // Haiku 4.5 has no `effort` capability.
        assert_eq!(model_effort_levels(Some("claude-haiku-4-5")), Some(Vec::new()));
        assert_eq!(
            resolve_cli_effort(Some("high"), "high", Some("claude-haiku-4-5")),
            None
        );
        assert_eq!(
            resolve_cli_effort(Some("xhigh"), "high", Some("claude-haiku-4-5")),
            None
        );

        // Sonnet 4.6 has `effort` and `max_effort` but NOT `xhigh_effort`.
        let s46 = model_effort_levels(Some("claude-sonnet-4-6")).expect("sonnet-4-6 is in the registry");
        assert!(
            !s46.iter().any(|l| l == "xhigh"),
            "xhigh must not be offered: {s46:?}"
        );
        assert!(s46.iter().any(|l| l == "max"));
        assert_eq!(
            resolve_cli_effort(Some("xhigh"), "high", Some("claude-sonnet-4-6")),
            None
        );
        assert_eq!(
            resolve_cli_effort(Some("high"), "high", Some("claude-sonnet-4-6")).as_deref(),
            Some("high"),
        );

        // Opus 5 has the lot.
        let o5 = model_effort_levels(Some("claude-opus-5")).expect("opus-5 is in the registry");
        assert!(o5.iter().any(|l| l == "xhigh"));
        assert_eq!(
            resolve_cli_effort(Some("xhigh"), "high", Some("claude-opus-5")).as_deref(),
            Some("xhigh"),
        );

        // The anti-allow-list rule (s790): an unknown model is NOT narrowed.
        assert_eq!(model_effort_levels(Some("claude-opus-9")), None);
        assert_eq!(
            resolve_cli_effort(Some("xhigh"), "high", Some("claude-opus-9")).as_deref(),
            Some("xhigh"),
        );
        // A bare alias resolves nothing here either — CC picks the model server-side.
        assert_eq!(model_effort_levels(Some("opus")), None);

        // A dated snapshot id belongs to its base model, and the `[1m]` hint is not part of the id.
        assert_eq!(
            model_effort_levels(Some("claude-sonnet-4-6-20260101")),
            model_effort_levels(Some("sonnet-4-6")),
        );
        assert_eq!(
            model_effort_levels(Some("claude-opus-5[1m]")),
            model_effort_levels(Some("opus-5")),
        );
        // …and a version suffix is NOT a date: Mythos 5.1 must not inherit Mythos 5's row, which
        // carries an EMPTY capability list. Caught by the whole-table test on the TS side.
        assert_eq!(model_effort_levels(Some("claude-mythos-5")), Some(Vec::new()));
        assert!(!model_effort_levels(Some("claude-mythos-5-1")).unwrap().is_empty());
    }

    #[test]
    fn effort_from_settings_doc_reads_cc_own_level() {
        // s804: what CC applies when `--effort` is omitted (the UI used to print "auto").
        let doc = serde_json::json!({ "effortLevel": "high", "model": "opus-5" });
        assert_eq!(effort_from_settings_doc(&doc).as_deref(), Some("high"));
        // Case and padding are the operator's business, not the bar's.
        assert_eq!(
            effort_from_settings_doc(&serde_json::json!({ "effortLevel": " XHigh " })).as_deref(),
            Some("xhigh"),
        );
        // Absent key → unknown, NOT a cheerful default. The caller renders "?".
        assert_eq!(effort_from_settings_doc(&serde_json::json!({})), None);
        // A level the CLI does not accept must not reach the bar — including the sentinel itself,
        // which is exactly the value this whole change exists to stop displaying.
        assert_eq!(
            effort_from_settings_doc(&serde_json::json!({ "effortLevel": "auto" })),
            None,
        );
        assert_eq!(
            effort_from_settings_doc(&serde_json::json!({ "effortLevel": "turbo" })),
            None,
        );
        // Wrong type → unknown, never a panic.
        assert_eq!(
            effort_from_settings_doc(&serde_json::json!({ "effortLevel": 3 })),
            None,
        );
    }

    #[test]
    fn per_model_effort_wins_over_the_top_level_key() {
        // s845 L14: the shape of a real settings file (CC 2.1.273): `/effort` writes both keys and
        // CC applies the per-model one when the model changes.
        let doc = serde_json::json!({
            "effortLevel": "medium",
            "modelSettings": {
                "claude-opus-5": { "effortLevel": "high" },
                "claude-fable-5-1": { "effortLevel": "medium" }
            }
        });
        assert_eq!(
            effort_for_model_from_settings_doc(&doc, "claude-opus-5").as_deref(),
            Some("high"),
        );
        // A model with no entry has no per-model answer — the caller then falls back to the
        // top-level key, and its hover must not claim a provenance it does not have.
        assert_eq!(effort_for_model_from_settings_doc(&doc, "claude-haiku-4-5"), None);
        // No `modelSettings` at all → None, never a panic.
        assert_eq!(
            effort_for_model_from_settings_doc(&serde_json::json!({ "effortLevel": "high" }), "x"),
            None,
        );
        // The same allow-list as every other effort source: a hand-edited level the CLI cannot
        // accept must not reach the bar through this door either.
        let bad = serde_json::json!({ "modelSettings": { "m": { "effortLevel": "turbo" } } });
        assert_eq!(effort_for_model_from_settings_doc(&bad, "m"), None);
    }

    fn effort_of(docs: &[(serde_json::Value, bool)], model: &str) -> Option<(String, Option<String>, bool)> {
        effort_from_settings_docs(docs, Some(model)).map(|e| (e.level, e.from_model, e.model_default))
    }

    #[test]
    fn opus_5_5_ignores_the_user_top_level_key_and_defaults_to_medium() {
        // T1803 (CC 2.1.280 docs): a top-level `effortLevel` in the USER file does not count for
        // Opus 5.5, which starts at `medium`.
        let user = serde_json::json!({ "effortLevel": "high" });
        let docs = [(user.clone(), true)];
        assert_eq!(
            effort_of(&docs, "claude-opus-5-5"),
            Some(("medium".into(), Some("claude-opus-5-5".into()), true)),
        );
        // The same file still reaches Opus 5 - the rule is not a prefix rule.
        assert_eq!(
            effort_of(&docs, "claude-opus-5"),
            Some(("high".into(), None, false))
        );
        // A PROJECT file's top-level key applies to every model, 5.5 included.
        let docs = [(serde_json::json!({ "effortLevel": "low" }), false), (user, true)];
        assert_eq!(effort_of(&docs, "opus-5-5"), Some(("low".into(), None, false)));
    }

    /// CC 2.1.354 docs: the USER file's top-level key is ignored from Opus / Sonnet / Haiku 5.5 and
    /// Fable 5.2 on. A list of ids had only Opus 5.5, so a new model read the user's old level.
    #[test]
    fn the_user_top_level_key_is_ignored_by_every_newer_model() {
        for id in [
            "opus-5-5",
            "opus-5-6",
            "sonnet-5-5",
            "sonnet-5-6",
            "haiku-5-5",
            "fable-5-2",
            "opus-6",
        ] {
            assert!(user_top_level_effort_ignored(id), "{id}");
        }
        for id in [
            "opus-5",
            "opus-4-8",
            "sonnet-5",
            "haiku-4-5",
            "3-5-haiku",
            "fable-5-1",
            "opus",
        ] {
            assert!(!user_top_level_effort_ignored(id), "{id}");
        }
        let docs = [(serde_json::json!({ "effortLevel": "high" }), true)];
        assert_eq!(
            effort_of(&docs, "claude-opus-5-6[1m]").map(|e| (e.0, e.2)),
            Some(("medium".into(), true))
        );
    }

    #[test]
    fn per_model_entry_is_found_by_the_short_id_too() {
        // CC keys `modelSettings` by the full id; a pane that knows `opus-5-5[1m]` still finds it.
        let docs = [(
            serde_json::json!({ "modelSettings": { "claude-opus-5-5": { "effortLevel": "xhigh" } } }),
            true,
        )];
        assert_eq!(
            effort_of(&docs, "opus-5-5[1m]"),
            Some(("xhigh".into(), Some("opus-5-5[1m]".into()), false)),
        );
        // Opus 5's entry is not Opus 5.5's.
        let docs = [(
            serde_json::json!({ "modelSettings": { "claude-opus-5": { "effortLevel": "max" } } }),
            true,
        )];
        assert_eq!(
            effort_of(&docs, "claude-opus-5-5").map(|e| e.0),
            Some("medium".into())
        );
    }

    /// Owner principle 2026-09-28: with no choice made for the launch the spawn passes no model,
    /// effort, permission or fallback flag, so Claude Code's own settings apply.
    #[test]
    fn no_launch_choice_means_no_flags() {
        assert_eq!(resolve_cli_model(None, ""), None);
        assert_eq!(resolve_cli_effort(None, "", None), None);
        assert!(permission_args("").is_empty());
        assert_eq!(resolve_cli_fallback_model(None, None), None);
    }

    #[test]
    fn permission_mode_is_read_from_permissions_default_mode() {
        let doc = serde_json::json!({"permissions": {"defaultMode": "acceptEdits", "allow": []}});
        assert_eq!(
            permission_mode_from_settings_doc(&doc).as_deref(),
            Some("acceptEdits")
        );
        assert_eq!(
            permission_mode_from_settings_doc(&serde_json::json!({"permissions": {}})),
            None
        );
        assert_eq!(
            permission_mode_from_settings_doc(&serde_json::json!({"defaultMode": "plan"})),
            None
        );
        assert_eq!(
            permission_mode_from_settings_doc(&serde_json::json!({"permissions": {"defaultMode": " "}})),
            None
        );
    }

    #[test]
    fn model_default_effort_reads_the_registry() {
        assert_eq!(
            model_default_effort(Some("claude-opus-5-5")).as_deref(),
            Some("medium")
        );
        assert_eq!(
            model_default_effort(Some("claude-opus-5")).as_deref(),
            Some("high")
        );
        let o55 = model_effort_levels(Some("claude-opus-5-5[1m]")).expect("opus-5-5 is in the registry");
        assert!(o55.iter().any(|l| l == "xhigh") && o55.iter().any(|l| l == "max"));
        // No `effort` capability, unknown model, bare alias: no default is claimed.
        assert_eq!(model_default_effort(Some("claude-haiku-4-5")), None);
        assert_eq!(model_default_effort(Some("claude-opus-9")), None);
        assert_eq!(model_default_effort(Some("opus")), None);
        assert!(effort_from_settings_docs(&[], Some("opus")).is_none());
    }

    #[test]
    fn model_from_settings_doc_carries_the_configured_name_verbatim() {
        // s804: the `[1m]` marker is kept: the session runs in a 1M window.
        assert_eq!(
            model_from_settings_doc(&serde_json::json!({ "model": "opus[1m]" })).as_deref(),
            Some("opus[1m]"),
        );
        // No manifest (s790): unknown-but-plausible names pass through.
        assert_eq!(
            model_from_settings_doc(&serde_json::json!({ "model": "some-future-model" })).as_deref(),
            Some("some-future-model"),
        );
        assert_eq!(model_from_settings_doc(&serde_json::json!({})), None);
        assert_eq!(
            model_from_settings_doc(&serde_json::json!({ "model": "  " })),
            None
        );
        assert_eq!(model_from_settings_doc(&serde_json::json!({ "model": 5 })), None);
    }

    #[test]
    fn extra_model_options_reads_ccs_own_picker_entries() {
        // The shape of a real ~/.claude.json (s804).
        let doc = serde_json::json!({
            "additionalModelOptionsCache": [
                { "value": "claude-fable-5[1m]", "label": "Fable", "description": "…" }
            ]
        });
        assert_eq!(extra_model_options(&doc), vec!["fable-5".to_string()]);
        // Absent / wrong-shaped / unusable entries yield nothing rather than junk rows.
        assert!(extra_model_options(&serde_json::json!({})).is_empty());
        assert!(extra_model_options(&serde_json::json!({ "additionalModelOptionsCache": {} })).is_empty());
        assert!(extra_model_options(
            &serde_json::json!({ "additionalModelOptionsCache": [{ "label": "x" }] })
        )
        .is_empty());
    }

    #[test]
    fn resolve_cli_fallback_model_precedence() {
        // Override wins; mapped through to_cli_model like --model.
        assert_eq!(
            resolve_cli_fallback_model(Some("sonnet-4-6"), Some("haiku")).as_deref(),
            Some("claude-sonnet-4-6"),
        );
        // No override → agent default.
        assert_eq!(
            resolve_cli_fallback_model(None, Some("opus-4-8")).as_deref(),
            Some("claude-opus-4-8")
        );
        // Neither set → None (no fallback, current behaviour).
        assert_eq!(resolve_cli_fallback_model(None, None), None);
        // Empty → None.
        assert_eq!(resolve_cli_fallback_model(Some(""), None), None);
        // Empty/whitespace override falls THROUGH to the agent default (cleared field ≠ "no fallback").
        assert_eq!(
            resolve_cli_fallback_model(Some("  "), Some("sonnet-4-6")).as_deref(),
            Some("claude-sonnet-4-6"),
        );
        // s790: an unknown --fallback-model passes through too; a silently omitted one leaves no
        // resilience while the settings claim one.
        assert_eq!(
            resolve_cli_fallback_model(Some("gpt-5"), None).as_deref(),
            Some("claude-gpt-5")
        );
    }

    // B419 review: managed settings win, an unreadable or broken file makes the mode unknown.
    #[test]
    fn b419_the_default_mode_reads_managed_settings_first_and_fails_closed() {
        use SettingsSource::*;
        let t = |s: &str| Text(s.to_string());
        let bypass = t(r#"{"permissions":{"defaultMode":"bypassPermissions"}}"#);
        let plan = t(r#"{"permissions":{"defaultMode":"plan"}}"#);
        assert_eq!(
            default_mode_from_sources(&[], &[Missing, plan.clone()]),
            Ok(Some("plan".into()))
        );
        assert_eq!(
            default_mode_from_sources(std::slice::from_ref(&bypass), std::slice::from_ref(&plan)),
            Ok(Some("bypassPermissions".into()))
        );
        assert_eq!(default_mode_from_sources(&[Missing], &[Missing]), Ok(None));
        assert_eq!(
            default_mode_from_sources(&[], &[t("{not json"), plan.clone()]),
            Err(())
        );
        assert_eq!(
            default_mode_from_sources(&[Unreadable], std::slice::from_ref(&plan)),
            Err(())
        );
        assert_eq!(default_mode_from_sources(&[bypass, plan.clone()], &[]), Err(()));
        assert_eq!(
            default_mode_from_sources(&[t("{}")], &[plan]),
            Ok(Some("plan".into()))
        );
    }

    #[test]
    fn b419_the_user_settings_follow_claude_config_dir() {
        use std::ffi::OsStr;
        use std::path::{Path, PathBuf};
        let home = Path::new("/mock/home");
        assert_eq!(
            cc_user_dir_from(Some(OsStr::new("/opt/cc")), Some(home)),
            Some(PathBuf::from("/opt/cc"))
        );
        assert_eq!(
            cc_user_dir_from(Some(OsStr::new("")), Some(home)),
            Some(home.join(".claude"))
        );
        assert_eq!(cc_user_dir_from(None, Some(home)), Some(home.join(".claude")));
        assert_eq!(cc_user_dir_from(None, None), None);
    }

    #[test]
    fn permission_args_maps_modes() {
        // The 3-way permission logic of the spawn (was inline + untested).
        assert_eq!(permission_args("on"), vec!["--dangerously-skip-permissions"]);
        assert_eq!(
            permission_args("bypassPermissions"),
            vec!["--dangerously-skip-permissions"]
        );
        // "off" / empty → no flag (claude asks per its own default).
        assert!(permission_args("off").is_empty());
        assert!(permission_args("").is_empty());
        // Any other mode → --permission-mode <value>.
        assert_eq!(permission_args("plan"), vec!["--permission-mode", "plan"]);
        assert_eq!(
            permission_args("acceptEdits"),
            vec!["--permission-mode", "acceptEdits"]
        );
    }
}

/// T1414: the models this machine has actually RUN. `claude --help` lists none, and a hardcoded
/// list drifted (a retired id dies three seconds in with "Model not found").
/// `~/.claude.json` `projects[*].lastModelUsage` names a model only after a call SUCCEEDED with it.
///
/// Pure core: the ids CC records -> the UI's short form (`claude-opus-4-8` → `opus-4-8`; the
/// `[1m]` suffix and a trailing release date are stripped, same model).
pub(crate) fn normalize_model_id(raw: &str) -> Option<String> {
    let id = raw.trim();
    let id = id.split('[').next().unwrap_or(id); // drop the "[1m]" context-window marker
    let id = id.strip_prefix("claude-").unwrap_or(id);
    // strip a trailing release date: haiku-4-5-20251001 → haiku-4-5
    let parts: Vec<&str> = id.split('-').collect();
    let id = match parts.last() {
        Some(last) if last.len() == 8 && last.chars().all(|c| c.is_ascii_digit()) => {
            parts[..parts.len() - 1].join("-")
        }
        _ => id.to_string(),
    };
    if id.is_empty() {
        None
    } else {
        Some(id)
    }
}

/// Pure core: pull the used-model ids out of a `~/.claude.json` document.
pub(crate) fn known_models_from_claude_json(doc: &serde_json::Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(projects) = doc.get("projects").and_then(|p| p.as_object()) {
        for proj in projects.values() {
            if let Some(usage) = proj.get("lastModelUsage").and_then(|u| u.as_object()) {
                for raw in usage.keys() {
                    if let Some(id) = normalize_model_id(raw) {
                        if !out.contains(&id) {
                            out.push(id);
                        }
                    }
                }
            }
        }
    }
    out.sort();
    out
}

#[tauri::command(async)]
pub(crate) fn known_models() -> Result<Vec<String>, String> {
    // s804: the ORDER of the sources is the point; merged as equals they made a picker of twenty
    // unusable entries. PRIMARY = what this machine can run: the models it has RUN
    // (`lastModelUsage`) and CC's cached extra options for this account
    // (`additionalModelOptionsCache`, e.g. the Fable window). Both are empty before the first run
    // of Claude Code; the answer is then the ALIASES the frontend adds (`opus`, `sonnet`, `haiku`,
    // `fable`, resolved server-side), NOT the binary scan, which lists every model the binary ever
    // knew (`Opus 4.0`, `Sonnet 4.0`, ...). The scan stays as `cli_scanned_models`, an opt-in.
    let mut out: Vec<String> = Vec::new();
    if let Some(home) = dirs::home_dir() {
        let path = home.join(".claude.json");
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(doc) = serde_json::from_str::<serde_json::Value>(&text) {
                for id in known_models_from_claude_json(&doc) {
                    if !out.contains(&id) {
                        out.push(id);
                    }
                }
                for id in extra_model_options(&doc) {
                    if !out.contains(&id) {
                        out.push(id);
                    }
                }
            }
        }
    }

    // An empty result is a real, ordinary condition (a first launch), not an error to shout about —
    // the frontend's aliases carry the picker on their own.
    out.sort();
    Ok(out)
}

/// The model ids compiled into the installed CLI. Opt-in only (s804): it lists every model the
/// binary has known, including ones the account cannot select. Empty when CLI is not installed.
///
/// B407: async + `spawn_blocking` (the first call scans the claude binary: the threading gate). A
/// failed join is an empty list, the same answer as "no CLI".
#[tauri::command]
pub(crate) async fn cli_scanned_models() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(binary_models_cached)
        .await
        .unwrap_or_default()
}

/// Pure core: CC's cached EXTRA picker options for this account (`additionalModelOptionsCache`,
/// e.g. the Fable entry), as selectable as the built-ins.
pub(crate) fn extra_model_options(doc: &serde_json::Value) -> Vec<String> {
    let Some(items) = doc.get("additionalModelOptionsCache").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        let Some(raw) = item.get("value").and_then(|v| v.as_str()) else {
            continue;
        };
        if let Some(id) = normalize_model_id(raw) {
            if !out.contains(&id) {
                out.push(id);
            }
        }
    }
    out
}

/// Pure core: the `model` of one settings document. No validation (s790: no manifest); only an
/// empty or non-string value is rejected. The `[1m]` marker is kept.
pub(crate) fn model_from_settings_doc(doc: &serde_json::Value) -> Option<String> {
    let v = doc.get("model")?.as_str()?.trim();
    if v.is_empty() {
        None
    } else {
        Some(v.to_string())
    }
}

/// The model Claude Code runs when the launcher passes no `--model`: its `model` setting (e.g.
/// `opus[1m]`). Same precedence as `cc_default_effort`; `None` = unknown, never an invented default.
#[tauri::command(async)]
pub(crate) fn cc_default_model(working_dir: Option<String>) -> Option<String> {
    for path in cc_settings_chain(working_dir.as_deref()) {
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(doc) = serde_json::from_str::<serde_json::Value>(&text) else {
            continue;
        };
        if let Some(model) = model_from_settings_doc(&doc) {
            return Some(model);
        }
    }
    None
}

/// The permission mode a session starts in with no permission flag: Claude Code's
/// `permissions.defaultMode`. Pure core; an empty or non-string value is no answer.
pub(crate) fn permission_mode_from_settings_doc(doc: &serde_json::Value) -> Option<String> {
    let v = doc.get("permissions")?.get("defaultMode")?.as_str()?.trim();
    if v.is_empty() {
        None
    } else {
        Some(v.to_string())
    }
}

/// `permissions.defaultMode` along the same settings chain as `cc_default_model` (project local,
/// project, user local, user; the first that sets it wins), with managed settings above all of them
/// (B419). `None` = Claude Code's own default (it asks) or not knowable. Async: a sync command would
/// read files on the UI thread.
#[tauri::command]
pub(crate) async fn cc_default_permission_mode(working_dir: Option<String>) -> Option<String> {
    cc_default_permission_mode_known(working_dir).await.ok().flatten()
}

/// B419 review: the default mode, or `Err(())` when it cannot be known - a settings file that is
/// there but unreadable or not JSON, or managed settings that disagree. The spawn records such a
/// session's mode as unknown (fail-closed), never as normal. Not covered: managed settings from an
/// OS policy (registry / plist) or from the server; an administrator's choice.
pub(crate) async fn cc_default_permission_mode_known(
    working_dir: Option<String>,
) -> Result<Option<String>, ()> {
    tauri::async_runtime::spawn_blocking(move || {
        let read = |path: &std::path::PathBuf| match std::fs::read_to_string(path) {
            Ok(text) => SettingsSource::Text(text),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => SettingsSource::Missing,
            Err(_) => SettingsSource::Unreadable,
        };
        let managed: Vec<SettingsSource> = cc_managed_settings_files().iter().map(read).collect();
        let chain: Vec<SettingsSource> = cc_settings_chain(working_dir.as_deref())
            .iter()
            .map(read)
            .collect();
        default_mode_from_sources(&managed, &chain)
    })
    .await
    .unwrap_or(Err(()))
}

/// One settings file as read: absent, its text, or there but unreadable.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum SettingsSource {
    Missing,
    Text(String),
    Unreadable,
}

/// Pure core of [`cc_default_permission_mode_known`]. Managed settings win when any sets the mode
/// (all that do must agree); then the chain, most specific first. A source that is there but
/// cannot be read or parsed makes the answer unknown.
pub(crate) fn default_mode_from_sources(
    managed: &[SettingsSource],
    chain: &[SettingsSource],
) -> Result<Option<String>, ()> {
    let mode_of = |src: &SettingsSource| -> Result<Option<String>, ()> {
        match src {
            SettingsSource::Missing => Ok(None),
            SettingsSource::Unreadable => Err(()),
            SettingsSource::Text(t) => serde_json::from_str::<serde_json::Value>(t)
                .map(|doc| permission_mode_from_settings_doc(&doc))
                .map_err(|_| ()),
        }
    };
    let mut managed_mode: Option<String> = None;
    for src in managed {
        if let Some(m) = mode_of(src)? {
            match &managed_mode {
                Some(prev) if prev != &m => return Err(()),
                _ => managed_mode = Some(m),
            }
        }
    }
    if managed_mode.is_some() {
        return Ok(managed_mode);
    }
    for src in chain {
        if let Some(m) = mode_of(src)? {
            return Ok(Some(m));
        }
    }
    Ok(None)
}

/// B627: the user's home folder, through this one helper (owners.json `home-dir`).
pub(crate) fn user_home() -> Option<std::path::PathBuf> {
    dirs::home_dir()
}

/// B419 review: the user's Claude Code folder - `CLAUDE_CONFIG_DIR` when set, else `~/.claude`.
pub(crate) fn cc_user_dir() -> Option<std::path::PathBuf> {
    cc_user_dir_from(
        std::env::var_os("CLAUDE_CONFIG_DIR").as_deref(),
        dirs::home_dir().as_deref(),
    )
}

/// Pure core of [`cc_user_dir`]; an empty `CLAUDE_CONFIG_DIR` counts as unset.
pub(crate) fn cc_user_dir_from(
    config_dir_env: Option<&std::ffi::OsStr>,
    home: Option<&std::path::Path>,
) -> Option<std::path::PathBuf> {
    match config_dir_env.filter(|v| !v.is_empty()) {
        Some(dir) => Some(std::path::PathBuf::from(dir)),
        None => home.map(|h| h.join(".claude")),
    }
}

/// B419 review: Claude Code's managed settings folder (the 2.1.316 binary names
/// `C:\Program Files\ClaudeCode` on Windows and `/Library/Application Support/ClaudeCode` on macOS;
/// Linux: `/etc/claude-code`).
pub(crate) fn cc_managed_settings_dir() -> std::path::PathBuf {
    if cfg!(windows) {
        std::path::PathBuf::from(r"C:\Program Files\ClaudeCode")
    } else if cfg!(target_os = "macos") {
        std::path::PathBuf::from("/Library/Application Support/ClaudeCode")
    } else {
        std::path::PathBuf::from("/etc/claude-code")
    }
}

/// `managed-settings.json`, then the `managed-settings.d/*.json` drop-ins (sorted by name).
fn cc_managed_settings_files() -> Vec<std::path::PathBuf> {
    let dir = cc_managed_settings_dir();
    let mut files = vec![dir.join("managed-settings.json")];
    if let Ok(rd) = std::fs::read_dir(dir.join("managed-settings.d")) {
        let mut dropins: Vec<std::path::PathBuf> = rd
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|x| x == "json"))
            .collect();
        dropins.sort();
        files.extend(dropins);
    }
    files
}

/// CC's settings files, most specific first: the project's, then the user's (B419 review: the
/// user's folder honours `CLAUDE_CONFIG_DIR`).
fn cc_settings_chain(working_dir: Option<&str>) -> Vec<std::path::PathBuf> {
    let mut chain: Vec<std::path::PathBuf> = Vec::new();
    if let Some(dir) = working_dir.map(str::trim).filter(|d| !d.is_empty()) {
        let base = std::path::Path::new(dir).join(".claude");
        chain.push(base.join("settings.local.json"));
        chain.push(base.join("settings.json"));
    }
    if let Some(base) = cc_user_dir() {
        chain.push(base.join("settings.local.json"));
        chain.push(base.join("settings.json"));
    }
    chain
}

/// Pure core: `effortLevel` of one settings document, validated against the CLI's levels, so a
/// hand-edited file cannot make the bar report a level that does not exist.
pub(crate) fn effort_from_settings_doc(doc: &serde_json::Value) -> Option<String> {
    let v = doc.get("effortLevel")?.as_str()?.trim().to_lowercase();
    if effort_allowed().iter().any(|a| a == &v) {
        Some(v)
    } else {
        None
    }
}

/// s845 L14: `/effort <level>` also writes a PER-MODEL entry, applied when the model changes.
/// MEASURED (CC 2.1.273): `"modelSettings": {"claude-opus-5": {"effortLevel": "medium"}, ...}`.
pub(crate) fn effort_for_model_from_settings_doc(doc: &serde_json::Value, model: &str) -> Option<String> {
    let entry = doc.get("modelSettings")?.get(model)?;
    effort_from_settings_doc(entry)
}

/// The effort shown when Claude Code's configuration decides, and WHERE it came from, so the hover
/// can say "high, from your claude-opus-5 setting".
#[derive(serde::Serialize)]
pub(crate) struct CcEffort {
    pub level: String,
    /// The model whose `modelSettings` entry supplied the level; `None` = the top-level key.
    pub from_model: Option<String>,
    /// T1803: no settings source set a level, so this is CC's default for the model (`defaultEffort`).
    pub model_default: bool,
}

/// Whether a top-level `effortLevel` in the USER settings file does not reach this model (short id).
/// CC docs, 2.1.354: ignored "for Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2, and newer models";
/// project, local and managed settings still apply. The registry carries no flag for it, so the rule
/// is spelled here by version: a list of ids missed every model after the one it was written for.
fn user_top_level_effort_ignored(short: &str) -> bool {
    let since = if short.contains("fable") || short.contains("mythos") {
        (5, 2)
    } else {
        (5, 5)
    };
    let mut version = short.split('-').filter_map(|part| part.parse::<u32>().ok());
    match version.next() {
        Some(major) => (major, version.next().unwrap_or(0)) >= since,
        None => false,
    }
}

/// Pure core of `cc_default_effort`: `docs` most specific first, each flagged `true` for a
/// USER-level file. Per file: the model's `modelSettings` entry, then the top-level `effortLevel`
/// (skipped in a user file for the models above). Nothing -> the registry default, marked as such.
pub(crate) fn effort_from_settings_docs(
    docs: &[(serde_json::Value, bool)],
    model: Option<&str>,
) -> Option<CcEffort> {
    let model = model.map(str::trim).filter(|m| !m.is_empty());
    let short = model.and_then(normalize_model_id);
    // CC keys `modelSettings` by the full id (`claude-opus-5`); the pane may know the short one.
    let full = short.as_deref().map(|s| format!("claude-{s}"));
    let user_top_level_ignored = short.as_deref().is_some_and(user_top_level_effort_ignored);
    for (doc, is_user) in docs {
        if let Some(m) = model {
            let hit = effort_for_model_from_settings_doc(doc, m).or_else(|| {
                full.as_deref()
                    .filter(|f| *f != m)
                    .and_then(|f| effort_for_model_from_settings_doc(doc, f))
            });
            if let Some(level) = hit {
                return Some(CcEffort {
                    level,
                    from_model: Some(m.to_string()),
                    model_default: false,
                });
            }
        }
        if *is_user && user_top_level_ignored {
            continue;
        }
        if let Some(level) = effort_from_settings_doc(doc) {
            return Some(CcEffort {
                level,
                from_model: None,
                model_default: false,
            });
        }
    }
    model_default_effort(model).map(|level| CcEffort {
        level,
        from_model: model.map(str::to_string),
        model_default: true,
    })
}

/// The effort Claude Code runs at when the launcher passes no `--effort` (s804: the bar printed the
/// "auto" sentinel while the session ran `high`). Read from CC's own settings chain, most specific
/// first; `None` = unknown, rendered as unknown.
///
/// s845 L14: with `model` given, its `modelSettings` entry wins over the top-level key in the same
/// file (CC's order), and the answer says which. T1803: on Opus 5.5 the user file's top-level key
/// does not apply, and with no source the registry default is the answer, flagged `model_default`.
#[tauri::command(async)]
pub(crate) fn cc_default_effort(working_dir: Option<String>, model: Option<String>) -> Option<CcEffort> {
    let user_dir = cc_user_dir();
    let docs: Vec<(serde_json::Value, bool)> = cc_settings_chain(working_dir.as_deref())
        .into_iter()
        .filter_map(|path| {
            let text = std::fs::read_to_string(&path).ok()?;
            let doc = serde_json::from_str::<serde_json::Value>(&text).ok()?;
            let is_user = user_dir.as_deref().is_some_and(|u| path.starts_with(u));
            Some((doc, is_user))
        })
        .collect();
    effort_from_settings_docs(&docs, model.as_deref())
}

/// Scan the installed CLI for model ids, once per binary (keyed by its len + mtime; a scan is ~0.3 s).
fn binary_models_cached() -> Vec<String> {
    use std::sync::Mutex;
    use std::sync::OnceLock;
    // allow(type_complexity): a named alias for a single function-local cache slot would be an
    // abstraction nobody else reads; the shape ((len, mtime), models) is documented right above.
    #[allow(clippy::type_complexity)]
    static CACHE: OnceLock<Mutex<Option<((u64, u64), Vec<String>)>>> = OnceLock::new();

    let Ok(bin) = crate::path::resolve_claude_path() else {
        return Vec::new();
    };
    let key = match std::fs::metadata(&bin) {
        Ok(m) => {
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            (m.len(), mtime)
        }
        Err(_) => return Vec::new(),
    };

    let cell = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cell.lock() {
        if let Some((cached_key, ids)) = guard.as_ref() {
            if *cached_key == key {
                return ids.clone();
            }
        }
    }

    // Dedupe AFTER normalising: `claude-haiku-4-5-20251001` and `claude-haiku-4-5` are one model.
    let mut ids: Vec<String> = Vec::new();
    for full in models_from_cli_binary(&bin) {
        if let Some(short) = normalize_model_id(&full) {
            if !ids.contains(&short) {
                ids.push(short);
            }
        }
    }
    log::info!("scanned {} for model ids: {} found", bin.display(), ids.len());
    if let Ok(mut guard) = cell.lock() {
        *guard = Some((key, ids.clone()));
    }
    ids
}

#[cfg(test)]
mod known_models_tests {
    use super::{known_models_from_claude_json, normalize_model_id};

    #[test]
    fn normalizes_the_ids_cc_records_into_the_short_form_the_ui_speaks() {
        assert_eq!(normalize_model_id("claude-opus-4-8").as_deref(), Some("opus-4-8"));
        // the [1m] suffix is a context-window marker, not a different model
        assert_eq!(
            normalize_model_id("claude-fable-5[1m]").as_deref(),
            Some("fable-5")
        );
        // …and neither is a release date
        assert_eq!(
            normalize_model_id("claude-haiku-4-5-20251001").as_deref(),
            Some("haiku-4-5")
        );
        assert_eq!(normalize_model_id("  ").as_deref(), None);
    }

    #[test]
    fn collects_every_model_that_actually_ran_here_across_projects() {
        // The shape of a real ~/.claude.json (s702): lastModelUsage lists a model only after a call
        // succeeded with it.
        let doc = serde_json::json!({
            "projects": {
                "C:/a": { "lastModelUsage": { "claude-opus-4-8": {}, "claude-fable-5[1m]": {} } },
                "C:/b": { "lastModelUsage": { "claude-haiku-4-5-20251001": {}, "claude-opus-4-8": {} } },
                "C:/c": { "somethingElse": 1 }
            }
        });
        assert_eq!(
            known_models_from_claude_json(&doc),
            vec!["fable-5", "haiku-4-5", "opus-4-8"],
            "deduped across projects, normalized, deterministic order"
        );
    }

    #[test]
    fn a_file_without_usage_data_yields_nothing_rather_than_a_guess() {
        assert!(known_models_from_claude_json(&serde_json::json!({})).is_empty());
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// s790: the model ids are compiled into the CLI binary (~265 MB native bundle), which is why the
// set changes with an update; `~/.claude.json` holds no model manifest. MEASURED: a full scan is
// ~0.3 s, re-run only when the binary changes. Not filtered: hiding an id the CLI accepts would
// be the allow-list again.
/// Chunk size for the streaming scan. The binary must never be read into memory whole.
const BIN_SCAN_CHUNK: usize = 1 << 20; // 1 MiB
/// Longest id we expect, used as the overlap so a match spanning two chunks is not lost.
const BIN_SCAN_OVERLAP: usize = 64;

/// Pull quoted `claude-<family>-<version>` ids out of a byte buffer. Quoted: the binary also holds
/// prose naming models (`claude-fable-5-mythos-5 for more i…`).
pub(crate) fn scan_model_ids(buf: &[u8]) -> Vec<String> {
    const FAMILIES: [&str; 4] = ["opus", "sonnet", "haiku", "fable"];
    let mut out: Vec<String> = Vec::new();
    let text = String::from_utf8_lossy(buf);
    for family in FAMILIES {
        let needle = format!("\"claude-{family}-");
        let mut from = 0usize;
        while let Some(rel) = text[from..].find(&needle) {
            let start = from + rel + 1; // skip the opening quote
            let rest = &text[start..];
            match rest.find('"') {
                Some(end) => {
                    let id = &rest[..end];
                    // Accept only ids whose tail is digits / dashes — this keeps `claude-opus-4-8`
                    // and `claude-opus-4-20250514` while rejecting `claude-fable-5-mythos-5`.
                    let tail = &id[format!("claude-{family}-").len() - 1..];
                    // At least one DIGIT: the binary holds bare prefixes like `"claude-fable-"`.
                    if !tail.is_empty()
                        && tail.chars().any(|c| c.is_ascii_digit())
                        && tail.chars().all(|c| c.is_ascii_digit() || c == '-')
                        && !out.iter().any(|e| e == id)
                    {
                        out.push(id.to_string());
                    }
                    from = start + end;
                }
                None => break,
            }
        }
    }
    out.sort();
    out
}

/// Scan the installed `claude` binary for model ids. Any IO problem -> an empty vec (the caller
/// keeps its other sources).
pub(crate) fn models_from_cli_binary(path: &std::path::Path) -> Vec<String> {
    use std::io::Read;
    let Ok(mut f) = std::fs::File::open(path) else {
        return Vec::new();
    };
    let mut found: Vec<String> = Vec::new();
    let mut buf = vec![0u8; BIN_SCAN_CHUNK + BIN_SCAN_OVERLAP];
    let mut carry = 0usize;
    loop {
        let read = match f.read(&mut buf[carry..]) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        let end = carry + read;
        for id in scan_model_ids(&buf[..end]) {
            if !found.contains(&id) {
                found.push(id);
            }
        }
        // Carry the tail forward so an id straddling the boundary is still seen whole.
        carry = BIN_SCAN_OVERLAP.min(end);
        buf.copy_within(end - carry..end, 0);
    }
    found.sort();
    found
}

#[cfg(test)]
mod binary_scan_tests {
    use super::scan_model_ids;

    #[test]
    fn finds_quoted_ids_including_the_ones_the_allow_list_refused() {
        let blob = br#"junk"claude-opus-5"more"claude-sonnet-5"x"claude-opus-4-8"end"#;
        let ids = scan_model_ids(blob);
        assert!(ids.iter().any(|i| i == "claude-opus-5"));
        assert!(ids.iter().any(|i| i == "claude-sonnet-5"));
        assert!(ids.iter().any(|i| i == "claude-opus-4-8"));
    }

    #[test]
    fn keeps_dated_release_ids() {
        let ids = scan_model_ids(br#""claude-opus-4-20250514""#);
        assert_eq!(ids, vec!["claude-opus-4-20250514"]);
    }

    #[test]
    fn rejects_prose_that_merely_mentions_a_model() {
        // Real string from the 2.1.220 binary — a doc line, not an id.
        let ids = scan_model_ids(br#""claude-fable-5-mythos-5 for more info""#);
        assert!(ids.is_empty(), "a sentence is not a model id, got {ids:?}");
    }

    #[test]
    fn rejects_a_bare_family_prefix_with_no_version() {
        // s790 regression: bare prefixes ("claude-fable-") were listed as models.
        let ids = scan_model_ids(br#""claude-fable-""claude-haiku-""#);
        assert!(
            ids.is_empty(),
            "a family with no version is not a model, got {ids:?}"
        );
    }

    #[test]
    fn ignores_unquoted_occurrences() {
        assert!(scan_model_ids(b"see claude-opus-5 in the docs").is_empty());
    }

    #[test]
    fn deduplicates() {
        let ids = scan_model_ids(br#""claude-opus-5""claude-opus-5""claude-opus-5""#);
        assert_eq!(ids, vec!["claude-opus-5"]);
    }

    #[test]
    fn an_empty_or_junk_buffer_yields_nothing_and_does_not_panic() {
        assert!(scan_model_ids(b"").is_empty());
        assert!(scan_model_ids(&[0xff, 0xfe, 0x00, 0x01]).is_empty());
    }
}

#[cfg(test)]
mod offered_models_tests {

    /// s790: the invariant behind the silent `--model` drop - every model the picker offers
    /// (`known_models_from_claude_json`) survives `to_cli_model`. No list of names, so it holds
    /// when new models appear.
    #[test]
    fn every_offered_model_survives_the_spawn_path() {
        use crate::model::{known_models_from_claude_json, to_cli_model};
        // Shape copied from the real ~/.claude.json on this machine, including the ids that used
        // to be rejected (opus-5, sonnet-5, opus-4-6) and the [1m] / release-date suffixes.
        let doc = serde_json::json!({
            "projects": {
                "a": { "lastModelUsage": {
                    "claude-opus-5[1m]": {}, "claude-sonnet-5": {},
                    "claude-opus-4-8": {}, "claude-opus-4-6": {},
                    "claude-fable-5": {}, "claude-haiku-4-5-20251001": {}
                }}
            }
        });
        let offered = known_models_from_claude_json(&doc);
        assert!(!offered.is_empty(), "fixture must produce candidates");
        for id in offered {
            assert!(
                to_cli_model(&id).is_some(),
                "the picker can offer '{id}' but the spawn path would refuse it and silently omit                  --model — the session would run a DIFFERENT model than every surface reports"
            );
        }
        // "auto" stays the one legitimate omission: it means "let the CLI decide".
        assert_eq!(to_cli_model("auto"), None);
    }
}
