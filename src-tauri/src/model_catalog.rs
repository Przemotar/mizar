// T1810 (s848) - Claude Code's model catalog, read from the INSTALLED binary at runtime.
//
// The generated manifest (`src/generated/cc-capabilities.<version>.json`) is a build-time snapshot:
// when Claude Code updated to a version that ships a new model, the launcher kept answering from
// the snapshot until someone regenerated it and rebuilt (T1803: pinned at 2.1.278, no Opus 5.5 row).
// This module reads the same catalog out of the binary the sessions actually run, once per binary
// (keyed on size + mtime, so an update in the background is picked up on the next call), and the
// frontend and `model.rs` prefer it over the snapshot. The snapshot stays as the fallback for a
// machine where the read fails.
//
// The parser mirrors `parseModelCatalog` in `scripts/cc-capabilities.mjs`; both are held to one
// fixture (`src/__tests__/fixtures/cc-model-catalog.*`), so they cannot drift apart silently.

use serde::{Deserialize, Serialize};

/// Content anchor of the catalog object in the bundle (never a minified identifier).
const CATALOG_ANCHOR: &str = "pricing_tiers:{";
/// How much text after the anchor the catalog may span (2.1.280: ~30 KB).
const CATALOG_WINDOW: usize = 256 * 1024;
/// Streaming-scan chunk; the ~200 MB binary is never read into memory whole.
const SCAN_CHUNK: usize = 1 << 20;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CatalogModel {
    pub id: String,
    pub family: Option<String>,
    pub display: Option<String>,
    pub window: Option<u64>,
    pub pricing: Option<String>,
    pub capabilities: Vec<String>,
    pub default_effort: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PricingTier {
    pub tier: String,
    pub input: f64,
    pub output: f64,
    pub cache_read: Option<f64>,
    /// B91: the rate above a prompt size (Haiku 5.5: 5x above 100K tokens, 2.1.293).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub long_prompt: Option<LongPromptRate>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LongPromptRate {
    pub above_tokens: f64,
    pub input: f64,
    pub output: f64,
    pub cache_read: Option<f64>,
}

/// B91: the `key:{...}` entries at depth 0 of an object's text, each with its inner text.
fn top_level_objects(text: &str) -> Vec<(&str, &str)> {
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(rel) = text[pos..].find(":{") {
        let colon = pos + rel;
        let key_start = text[..colon]
            .rfind(|c: char| !is_key_char(c))
            .map(|i| i + 1)
            .unwrap_or(0);
        let key = &text[key_start..colon];
        let body_start = colon + 2;
        let mut depth = 1usize;
        let mut end = None;
        for (k, c) in text[body_start..].char_indices() {
            match c {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        end = Some(body_start + k);
                        break;
                    }
                }
                _ => {}
            }
        }
        let Some(end) = end else { break };
        if !key.is_empty() && key_start >= pos {
            out.push((key, &text[body_start..end]));
        }
        pos = end + 1;
    }
    out
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct ModelAlias {
    pub alias: String,
    pub target: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelCatalog {
    pub models: Vec<CatalogModel>,
    pub pricing_tiers: Vec<PricingTier>,
    pub aliases: Vec<ModelAlias>,
}

/// What the frontend gets: the catalog of the installed binary, or why there is none.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LiveModelCatalog {
    /// `claude --version` of the binary the catalog was read from (or tried).
    pub cc_version: Option<String>,
    pub catalog: Option<ModelCatalog>,
    pub error: Option<String>,
}

/// Text between the first `from` and the next `stop` (within `max` bytes), or None.
fn between<'a>(text: &'a str, from: &str, stop: &str, max: usize) -> Option<&'a str> {
    let i = text.find(from)? + from.len();
    let mut end = (i + max).min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let rest = &text[i..end];
    rest.find(stop).map(|j| &rest[..j])
}

/// A plain decimal or exponent number (`200000`, `1e6`, `0.2`), or None.
fn num(raw: Option<&str>) -> Option<f64> {
    let v = raw?.trim();
    let ok = !v.is_empty()
        && v.chars().next().is_some_and(|c| c.is_ascii_digit() || c == '.')
        && v.chars().all(|c| c.is_ascii_digit() || c == '.' || c == 'e');
    if ok {
        v.parse().ok()
    } else {
        None
    }
}

fn is_key_char(c: char) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_'
}

/// Parse the catalog out of a text containing the anchor. Pure. Mirrors `parseModelCatalog`.
pub(crate) fn parse_model_catalog(text: &str) -> Option<ModelCatalog> {
    let start = text.find(CATALOG_ANCHOR)?;
    let models_at = start + text[start..].find("models:[{id:\"claude-")?;

    // Price tiers: `key:{input:5,output:25,cache_write_5m:6.25,...,cache_read:0.5,...}`.
    let mut pricing_tiers = Vec::new();
    let tier_text = &text[start + CATALOG_ANCHOR.len()..models_at];
    // B91 (2.1.295): a tier can nest an object (`haiku_55:{...,long_prompt:{...}}`), so the table
    // is walked by brace depth; the flat scan skipped haiku_55 and read long_prompt as a tier.
    for (key, raw) in top_level_objects(tier_text) {
        let nested = top_level_objects(raw);
        let mut flat = raw.to_string();
        for (nk, nb) in &nested {
            flat = flat.replacen(&format!("{nk}:{{{nb}}}"), "", 1);
        }
        let body = format!(",{flat},");
        let (Some(input), Some(output)) = (
            num(between(&body, ",input:", ",", 400)),
            num(between(&body, ",output:", ",", 400)),
        ) else {
            continue;
        };
        let long_prompt = nested
            .iter()
            .find(|(k, _)| *k == "long_prompt")
            .and_then(|(_, lb)| {
                let lb = format!(",{lb},");
                Some(LongPromptRate {
                    above_tokens: num(between(&lb, ",above_prompt_tokens:", ",", 400))?,
                    input: num(between(&lb, ",input:", ",", 400))?,
                    output: num(between(&lb, ",output:", ",", 400))?,
                    cache_read: num(between(&lb, ",cache_read:", ",", 400)),
                })
            });
        pricing_tiers.push(PricingTier {
            tier: key.to_string(),
            input,
            output,
            cache_read: num(between(&body, ",cache_read:", ",", 400)),
            long_prompt,
        });
    }

    // Rows, each bounded by the next row's start.
    let aliases_at = text[models_at..]
        .find("],aliases:{")
        .map(|i| models_at + i)
        .unwrap_or(text.len());
    let mut starts = Vec::new();
    let mut from = models_at;
    while let Some(rel) = text[from..].find("{id:\"claude-") {
        let at = from + rel;
        if at >= aliases_at {
            break;
        }
        starts.push(at);
        from = at + 1;
    }
    let mut models: Vec<CatalogModel> = Vec::new();
    for (n, &at) in starts.iter().enumerate() {
        let end = starts.get(n + 1).copied().unwrap_or(aliases_at);
        let row = &text[at..end];
        let Some(id) = between(row, "{id:\"", "\"", 400) else {
            continue;
        };
        if id.is_empty() || models.iter().any(|m| m.id == id) {
            continue;
        }
        let window = between(row, "context:{", "}", 400)
            .and_then(|ctx| num(between(&format!(",{ctx},"), ",window:", ",", 400)))
            .map(|w| w as u64);
        let capabilities = between(row, "capabilities:[", "]", 2000)
            .map(|c| {
                c.split(',')
                    .map(|x| x.replace('"', ""))
                    .filter(|x| !x.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        models.push(CatalogModel {
            id: id.to_string(),
            family: between(row, "family:\"", "\"", 400).map(str::to_string),
            display: between(row, "display_name:\"", "\"", 400).map(str::to_string),
            window,
            pricing: between(row, "pricing:\"", "\"", 400).map(str::to_string),
            capabilities,
            default_effort: between(row, "default_effort:\"", "\"", 400).map(str::to_string),
        });
    }

    // Aliases: `opus:{default:"claude-...",per_provider:{...}},sonnet:{default:...}`.
    let mut aliases = Vec::new();
    if aliases_at < text.len() {
        let mut end = (aliases_at + 8000).min(text.len());
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        let mut alias_text = &text[aliases_at..end];
        if let Some(stop) = alias_text.find("},defaults:") {
            alias_text = &alias_text[..stop];
        }
        let needle = ":{default:\"";
        let mut pos = 0;
        while let Some(rel) = alias_text[pos..].find(needle) {
            let colon = pos + rel;
            let key_start = alias_text[..colon]
                .rfind(|c: char| !is_key_char(c))
                .map(|i| i + 1)
                .unwrap_or(0);
            let key = &alias_text[key_start..colon];
            let value_start = colon + needle.len();
            let Some(close) = alias_text[value_start..].find('"') else {
                break;
            };
            let target = &alias_text[value_start..value_start + close];
            pos = value_start + close;
            if key.chars().next().is_some_and(|c| c.is_ascii_lowercase()) && !target.is_empty() {
                aliases.push(ModelAlias {
                    alias: key.to_string(),
                    target: target.to_string(),
                });
            }
        }
    }

    if models.is_empty() {
        return None;
    }
    Some(ModelCatalog {
        models,
        pricing_tiers,
        aliases,
    })
}

/// Find the catalog in the binary by streaming it, then parse a window after the anchor.
pub(crate) fn catalog_from_binary(path: &std::path::Path) -> Result<ModelCatalog, String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let anchor = CATALOG_ANCHOR.as_bytes();
    let overlap = anchor.len();
    let mut buf = vec![0u8; SCAN_CHUNK + overlap];
    let mut carry = 0usize;
    let mut consumed: u64 = 0; // file offset of buf[0]
    let found = loop {
        let read = f.read(&mut buf[carry..]).map_err(|e| format!("read: {e}"))?;
        if read == 0 {
            break None;
        }
        let end = carry + read;
        if let Some(i) = buf[..end].windows(anchor.len()).position(|w| w == anchor) {
            break Some(consumed + i as u64);
        }
        let keep = overlap.min(end);
        consumed += (end - keep) as u64;
        buf.copy_within(end - keep..end, 0);
        carry = keep;
    };
    let offset = found.ok_or("the model catalog anchor was not found in the binary")?;
    f.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("seek: {e}"))?;
    let mut window = Vec::with_capacity(CATALOG_WINDOW);
    f.take(CATALOG_WINDOW as u64)
        .read_to_end(&mut window)
        .map_err(|e| format!("read catalog: {e}"))?;
    parse_model_catalog(&String::from_utf8_lossy(&window))
        .ok_or_else(|| "the model catalog anchor matched but no model rows parsed".to_string())
}

type CacheSlot = Option<((u64, u64), LiveModelCatalog)>;

fn cache() -> &'static std::sync::Mutex<CacheSlot> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<CacheSlot>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

/// The installed binary's catalog, re-read only when the binary changed (size or mtime).
pub(crate) fn live_catalog_blocking() -> LiveModelCatalog {
    let bin = match crate::path::resolve_claude_path() {
        Ok(b) => b,
        Err(e) => {
            return LiveModelCatalog {
                cc_version: None,
                catalog: None,
                error: Some(e),
            }
        }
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
        Err(e) => {
            return LiveModelCatalog {
                cc_version: None,
                catalog: None,
                error: Some(format!("stat {}: {e}", bin.display())),
            }
        }
    };
    if let Ok(guard) = cache().lock() {
        if let Some((k, v)) = guard.as_ref() {
            if *k == key {
                return v.clone();
            }
        }
    }
    let cc_version = crate::diagnostics::claude_version_blocking().ok().and_then(|v| {
        v.split_whitespace()
            .find(|w| w.chars().next().is_some_and(|c| c.is_ascii_digit()) && w.contains('.'))
            .map(str::to_string)
    });
    let result = match catalog_from_binary(&bin) {
        Ok(catalog) => LiveModelCatalog {
            cc_version,
            catalog: Some(catalog),
            error: None,
        },
        Err(e) => LiveModelCatalog {
            cc_version,
            catalog: None,
            error: Some(e),
        },
    };
    log::info!(
        "model catalog from {}: {} models (claude {:?}){}",
        bin.display(),
        result.catalog.as_ref().map_or(0, |c| c.models.len()),
        result.cc_version,
        result
            .error
            .as_ref()
            .map(|e| format!(", error: {e}"))
            .unwrap_or_default()
    );
    if let Ok(mut guard) = cache().lock() {
        *guard = Some((key, result.clone()));
    }
    result
}

/// The rows of the already-read live catalog as JSON values (the manifest's row shape), without
/// triggering a read. `None` until the frontend's first `live_model_catalog` call has landed.
pub(crate) fn cached_rows() -> Option<Vec<serde_json::Value>> {
    let guard = cache().lock().ok()?;
    let (_, live) = guard.as_ref()?;
    let catalog = live.catalog.as_ref()?;
    Some(
        catalog
            .models
            .iter()
            .filter_map(|m| serde_json::to_value(m).ok())
            .collect(),
    )
}

/// T1810: the model catalog of the installed Claude Code, read at launch and whenever the binary
/// changes. Off the main thread: the first call streams the ~200 MB binary (~0.3 s).
#[tauri::command]
pub(crate) async fn live_model_catalog() -> LiveModelCatalog {
    tauri::async_runtime::spawn_blocking(live_catalog_blocking)
        .await
        .unwrap_or_else(|e| LiveModelCatalog {
            cc_version: None,
            catalog: None,
            error: Some(format!("live_model_catalog task: {e}")),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = include_str!("../../src/__tests__/fixtures/cc-model-catalog.2.1.280.txt");
    const EXPECTED: &str = include_str!("../../src/__tests__/fixtures/cc-model-catalog.expected.json");

    #[test]
    fn parses_the_real_catalog_excerpt_exactly_like_the_generator() {
        let want: ModelCatalog = serde_json::from_str(EXPECTED).expect("expected fixture parses");
        let got = parse_model_catalog(FIXTURE).expect("catalog parses");
        assert_eq!(got, want);
    }

    #[test]
    fn a_tier_with_a_nested_long_prompt_rate_is_read_like_the_generator() {
        // B91: 2.1.295's haiku_55 nests long_prompt:{...}; the flat scan dropped the tier.
        let fixture = include_str!("../../src/__tests__/fixtures/cc-model-catalog.2.1.295-haiku55.txt");
        let expected =
            include_str!("../../src/__tests__/fixtures/cc-model-catalog.2.1.295-haiku55.expected.json");
        let want: ModelCatalog = serde_json::from_str(expected).expect("expected fixture parses");
        let got = parse_model_catalog(fixture).expect("catalog parses");
        assert_eq!(got, want);
        let h = got
            .pricing_tiers
            .iter()
            .find(|t| t.tier == "haiku_55")
            .expect("haiku_55 read");
        assert_eq!((h.input, h.output), (0.1, 0.5));
        assert_eq!(h.long_prompt.as_ref().map(|l| l.above_tokens), Some(100_000.0));
        assert!(!got.pricing_tiers.iter().any(|t| t.tier == "long_prompt"));
    }

    #[test]
    fn a_row_never_borrows_a_field_from_its_neighbour() {
        // Sonnet 4.6 has no `default_effort` in the catalog; the row after it does. The fixed-size
        // slice the generator used before T1810 read the neighbour's value.
        let got = parse_model_catalog(FIXTURE).unwrap();
        let row = got.models.iter().find(|m| m.id == "claude-sonnet-4-6").unwrap();
        assert_eq!(row.default_effort, None);
        let haiku35 = got.models.iter().find(|m| m.id == "claude-3-5-haiku").unwrap();
        assert_eq!(haiku35.window, None);
    }

    #[test]
    fn an_unknown_model_in_a_newer_catalog_is_read_with_its_fields() {
        let text = r#"x={schema_version:1,pricing_tiers:{tier_7_35:{input:7,output:35,cache_read:0.7}},models:[{id:"claude-nova-1",family:"nova",display_name:"Nova 1",context:{window:2e6},pricing:"tier_7_35",capabilities:["effort","max_effort"],default_effort:"low"}],aliases:{nova:{default:"claude-nova-1"}},defaults:{}}"#;
        let got = parse_model_catalog(text).unwrap();
        assert_eq!(got.models.len(), 1);
        let m = &got.models[0];
        assert_eq!(m.display.as_deref(), Some("Nova 1"));
        assert_eq!(m.window, Some(2_000_000));
        assert_eq!(m.default_effort.as_deref(), Some("low"));
        assert_eq!(got.pricing_tiers[0].input, 7.0);
        assert_eq!(got.aliases[0].target, "claude-nova-1");
    }

    #[test]
    fn no_anchor_or_no_rows_is_none_not_an_empty_catalog() {
        assert!(parse_model_catalog("nothing here").is_none());
        assert!(parse_model_catalog("pricing_tiers:{a:{input:1,output:2}}").is_none());
    }

    /// Opt-in (`cargo test --lib -- --ignored installed_binary`): reads the REAL installed Claude
    /// Code, which is a machine fact, not a repo fact, so it never runs by default.
    #[test]
    #[ignore]
    fn installed_binary_catalog_reads_and_agrees_with_the_committed_manifest() {
        let live = live_catalog_blocking();
        let catalog = live.catalog.expect("the installed binary's catalog reads");
        let manifest: serde_json::Value =
            serde_json::from_str(crate::cc_capabilities_manifest::CC_CAPABILITIES_JSON).unwrap();
        if manifest["ccVersion"].as_str() == live.cc_version.as_deref() {
            let committed: Vec<CatalogModel> =
                serde_json::from_value(manifest["entries"]["modelCapabilities"]["value"].clone()).unwrap();
            assert_eq!(catalog.models, committed);
        }
        assert!(catalog.models.len() >= 15);
        assert!(!catalog.aliases.is_empty());
    }

    #[test]
    fn the_binary_scan_finds_an_anchor_that_straddles_a_chunk_boundary() {
        let dir = std::env::temp_dir().join(format!("lc-catalog-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("fake-claude.bin");
        let mut bytes = vec![b'z'; SCAN_CHUNK - 5];
        bytes.extend_from_slice(FIXTURE.as_bytes());
        std::fs::write(&path, &bytes).unwrap();
        let got = catalog_from_binary(&path).expect("found across the boundary");
        assert_eq!(got.models.len(), 6);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
