// Path / binary resolution (s276), pure: MSYS path normalisation, `claude` binary discovery
// (cfg-gated), repo-root walk-up, working-dir resolution, the claude-projects dir sanitiser.

use std::path::PathBuf;

/// Normalise an MSYS/Cygwin-style path segment to Windows form so the DLL loader doesn't crash:
///   /c/work/x → C:\work\x ·/cygdrive/c/foo → C:\foo · C:\Windows → passthrough · /usr/bin → as-is.
pub(crate) fn convert_msys_path(seg: &str) -> String {
    // /cygdrive/<letter>/... → <LETTER>:\...
    if let Some(rest) = seg.strip_prefix("/cygdrive/") {
        let mut it = rest.splitn(2, '/');
        if let (Some(drive), Some(tail)) = (it.next(), it.next()) {
            // Defensive: check the drive letter via bytes[0] instead of .chars().unwrap()
            // so there is no panic path even in the edge case (an empty drive segment).
            if drive.len() == 1 && drive.as_bytes().first().is_some_and(|b| b.is_ascii_alphabetic()) {
                return format!("{}:\\{}", drive.to_ascii_uppercase(), tail.replace('/', "\\"));
            }
        }
    }
    // /<letter>/... → <LETTER>:\...
    if seg.starts_with('/') && seg.len() >= 3 {
        let bytes = seg.as_bytes();
        if bytes[1].is_ascii_alphabetic() && bytes[2] == b'/' {
            let drive = (bytes[1] as char).to_ascii_uppercase();
            let tail = &seg[3..];
            return format!("{}:\\{}", drive, tail.replace('/', "\\"));
        }
    }
    // Anything else (`C:\...`, bare `/usr/bin`) stays verbatim: the sanitiser only prevents the DLL
    // loader crash.
    seg.to_string()
}

// The `claude` binary for a session: the SAME claude the user's terminal runs. The native `.exe`
// (~/.local/bin) is preferred over the older npm `.cmd` shim, and probed by absolute path: a
// GUI-launched process often lacks ~/.local/bin on PATH, and `which` alone fell back to a stale npm
// copy. Search: %APPDATA%\npm\claude.{cmd,ps1,bat}, ~/.local/bin/claude.exe, PATH .{cmd,ps1,bat,exe}.
/// B561: where a Windows install puts `claude.exe`, probed by absolute path in this order (a GUI
/// start's PATH is often stale): the native installer's default, WinGet's link folder, a per-user
/// Programs install, the old local install, scoop's shims. A fresh machine had only the first and
/// the npm shim probed, so a WinGet or scoop install read as "Claude Code not found".
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn windows_exe_locations(
    home: &std::path::Path,
    local_app_data: Option<&std::path::Path>,
) -> Vec<PathBuf> {
    let mut v = vec![home.join(".local").join("bin").join("claude.exe")];
    if let Some(l) = local_app_data {
        v.push(
            l.join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join("claude.exe"),
        );
        v.push(l.join("Programs").join("claude").join("claude.exe"));
    }
    v.push(home.join(".claude").join("local").join("claude.exe"));
    v.push(home.join("scoop").join("shims").join("claude.exe"));
    v
}

/// B704 (take back took 16 s): a `which` that misses scans every PATH folder with every PATHEXT
/// extension - ~200 ms on the user's machine (1.12), and a session's start ran seven of them. A
/// found path is reused while the file exists; a miss is believed for a minute (a program installed
/// meanwhile is found within it).
const WHICH_MISS_TTL: std::time::Duration = std::time::Duration::from_secs(60);

type WhichCache = std::sync::Mutex<std::collections::HashMap<String, (Option<PathBuf>, std::time::Instant)>>;

fn which_cache() -> &'static WhichCache {
    static C: std::sync::OnceLock<WhichCache> = std::sync::OnceLock::new();
    C.get_or_init(Default::default)
}

/// The cached answer for `name`, when it still holds (a hit whose file exists; a fresh miss). Pure
/// apart from the file check.
pub(crate) fn cached_answer(
    entry: Option<&(Option<PathBuf>, std::time::Instant)>,
    now: std::time::Instant,
) -> Option<Option<PathBuf>> {
    match entry? {
        (Some(p), _) if p.exists() => Some(Some(p.clone())),
        (None, at) if now.duration_since(*at) < WHICH_MISS_TTL => Some(None),
        _ => None,
    }
}

/// The user's home folder - the one place path.rs asks for it (B775 added a fourth caller; the
/// owners ratchet allows path.rs three direct ones).
pub(crate) fn user_home() -> Option<PathBuf> {
    dirs::home_dir()
}

/// `which::which(name)`, cached (B704).
pub(crate) fn which_cached(name: &str) -> Option<PathBuf> {
    let now = std::time::Instant::now();
    if let Ok(c) = which_cache().lock() {
        if let Some(hit) = cached_answer(c.get(name), now) {
            return hit;
        }
    }
    // B775: an app opened from Finder / the Dock has launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin),
    // so Homebrew's tmux (and every tool there) was never found; search the PATH sessions get.
    #[cfg(not(windows))]
    let found = {
        let inherited = std::env::var("PATH").unwrap_or_default();
        let enriched = enrich_path(&inherited, user_home().as_deref(), false);
        let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
        which::which_in(name, Some(enriched), cwd).ok()
    };
    #[cfg(windows)]
    let found = which::which(name).ok();
    if let Ok(mut c) = which_cache().lock() {
        c.insert(name.to_string(), (found.clone(), now));
    }
    found
}

/// Is `name` a command on this process's PATH (cached, B704).
pub(crate) fn on_path_cached(name: &str) -> bool {
    which_cached(name).is_some()
}

#[cfg(windows)]
pub(crate) fn resolve_claude_path() -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(home) = user_home() {
        // The `.exe` installs first, by ABSOLUTE path (see above).
        for p in windows_exe_locations(&home, dirs::data_local_dir().as_deref()) {
            if p.exists() {
                candidates.push(p);
            }
        }
        let npm_dir = home.join("AppData").join("Roaming").join("npm");
        for ext in &["cmd", "ps1", "bat"] {
            let p = npm_dir.join(format!("claude.{ext}"));
            if p.exists() {
                candidates.push(p);
            }
        }
    }
    for ext in &["cmd", "ps1", "bat", "exe"] {
        if let Some(p) = which_cached(&format!("claude.{ext}")) {
            if !candidates.iter().any(|c| c == &p) {
                candidates.push(p);
            }
        }
    }
    if let Some(p) = which_cached("claude") {
        if !candidates.iter().any(|c| c == &p) {
            candidates.push(p);
        }
    }
    // Prefer .exe (a direct spawn): a .cmd shim adds a cmd.exe layer that hangs on ConPTY
    // pseudo-handles (MEASURED: cmd.exe alive at 0% CPU, claude.exe never spawned).
    for p in &candidates {
        let is_exe = p
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.eq_ignore_ascii_case("exe"))
            .unwrap_or(false);
        if is_exe {
            return Ok(p.clone());
        }
    }
    // B867: installed by npm, pnpm or yarn: the program its shim starts, without cmd.exe between
    if let Some(exe) = candidates
        .iter()
        .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd")))
        .find_map(|p| crate::claude_shim::exe_behind_shim(p))
    {
        return Ok(exe);
    }
    // .exe not found — fall back to first candidate (.cmd / .ps1 / .bat)
    if let Some(p) = candidates.first() {
        log::warn!(
            "resolve_claude_path FALLBACK to non-.exe ({}) — direct Bun .exe \
             preferred. cmd.exe wrapper may stall in PTY context.",
            p.display()
        );
        return Ok(p.clone());
    }
    Err(
        "claude binary not found in PATH. Install it with the native installer \
         (PowerShell: irm https://claude.ai/install.ps1 | iex) or npm."
            .into(),
    )
}

#[cfg(not(windows))]
pub(crate) fn resolve_claude_path() -> Result<PathBuf, String> {
    // opened from Finder: the `claude` the user's own shell runs (npm under nvm, fnm, a prefix)
    if let Some(path) = crate::login_env::wait().and_then(|e| e.path.as_deref()) {
        if let Ok(p) = which::which_in("claude", Some(path), "/") {
            return Ok(p);
        }
    }
    if let Ok(p) = which::which("claude") {
        return Ok(p);
    }
    // s703: a GUI launch gets the MINIMAL system PATH (no shell profile), so `which` misses user
    // installs; the well-known install locations are probed first.
    let mut candidates: Vec<PathBuf> = vec![
        PathBuf::from("/opt/homebrew/bin/claude"),
        PathBuf::from("/usr/local/bin/claude"),
    ];
    if let Some(home) = user_home() {
        candidates.insert(0, home.join(".local").join("bin").join("claude"));
        candidates.push(home.join(".claude").join("local").join("claude"));
        candidates.push(home.join(".npm-global").join("bin").join("claude"));
    }
    for c in &candidates {
        if c.is_file() {
            log::info!("resolve_claude_path: PATH miss (GUI env) → known location {c:?}");
            return Ok(c.clone());
        }
    }
    Err(format!(
        "claude not in PATH and not at any known install location ({}).",
        candidates
            .iter()
            .map(|p| p.display().to_string())
            .collect::<Vec<_>>()
            .join(", ")
    ))
}

/// The MAIN worktree root via `git rev-parse --path-format=absolute --git-common-dir` (`<main>/.git`
/// from ANY worktree). `None` when git is unavailable, cwd is no repo, or the output is unparseable
/// (callers fall back to their walk-up). T919: a linked worktree is a FULL checkout (`agents.toml`, a
/// `.git` FILE), so a marker walk-up stops there and a later `git worktree add` NESTED a worktree in
/// a worktree (which breaks CC's transcript paths). Windowless on Windows.
pub(crate) fn git_main_worktree_root(cwd: &std::path::Path) -> Option<PathBuf> {
    // B273: the safe `-c` overrides, windowless on Windows; B702: bounded like every local git read.
    let out =
        crate::git_cmds::git_out(cwd, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).ok()?;
    if !out.status.success() {
        return None;
    }
    let common = String::from_utf8_lossy(&out.stdout);
    let common = common.trim();
    if common.is_empty() {
        return None;
    }
    // `<main>/.git` → parent = the main worktree root.
    PathBuf::from(common).parent().map(|p| p.to_path_buf())
}

/// Does this build read its project list from the folder it is started in? B900: only a development
/// build. `mizar` typed in a cloned repository started Mizar there, and that folder's `agents.toml` or
/// `agents-config.yaml` was taken for the user's own list.
pub(crate) const LISTS_FROM_CWD: bool = cfg!(debug_assertions);

/// The registry at or above `cwd`.
fn registry_root_at(cwd: PathBuf) -> Option<PathBuf> {
    // T919: anchor at the MAIN worktree root (see git_main_worktree_root); the walk-up is the fallback.
    if let Some(main_root) = git_main_worktree_root(&cwd) {
        if main_root.join("agents.toml").exists() {
            return Some(main_root);
        }
    }
    // Walk up from cwd looking for agents.toml. The repo root is the level where .git lives.
    cwd.ancestors()
        .find(|d| d.join("agents.toml").exists())
        .map(|d| d.to_path_buf())
}

pub(crate) fn find_repo_root() -> Option<PathBuf> {
    if LISTS_FROM_CWD {
        if let Some(root) = std::env::current_dir().ok().and_then(registry_root_at) {
            return Some(root);
        }
    }
    // s703: a GUI launch has cwd "/" and found no registry; the bootstrap chain of
    // resolve_working_dir: env override -> this identity's projects-root setting (T1843) -> exe-dir walk-up.
    if let Ok(env_root) = std::env::var("CLAUDE_LAUNCHER_REPO_ROOT") {
        let p = PathBuf::from(env_root);
        if p.join("agents.toml").exists() {
            log::info!("find_repo_root: CLAUDE_LAUNCHER_REPO_ROOT → {p:?}");
            return Some(p);
        }
    }
    // T1843: a per-identity setting, not the machine-global `~/.lab/repo-root` (every copy of the
    // launcher read the first copy's projects).
    if let Some(p) = crate::projects_root::projects_root() {
        if p.join("agents.toml").exists() {
            log::info!("find_repo_root: projects-root setting → {p:?}");
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe;
        while cur.pop() {
            if cur.join("agents.toml").exists() {
                log::info!("find_repo_root: exe-dir walk-up → {cur:?}");
                return Some(cur);
            }
        }
    }
    None
}

/// Collapse `.` and `..` lexically (no filesystem, no symlinks): `C:\Repo\..\Bare` → `C:\Bare`. `..`
/// pops only a preceding `Normal` segment; a leading `..` stays. So `../Bare` gives a clean cwd and a
/// clean `~/.claude/projects/<sanitized>` dir.
pub(crate) fn normalize_lexically(p: &std::path::Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                } else {
                    out.push(comp.as_os_str());
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Sanitise an absolute path into claude-code's `~/.claude/projects/<id>/` dir-name form
/// (non-alphanumeric / non-`-` chars → `-`).
///
/// B332, MEASURED on 2.1.310 (macOS): Claude Code works on the NFC form of the path (a folder
/// named with a decomposed `é` is filed as `caf--nfd`, one `-` for the accent), replaces per UTF-16
/// unit (JS `replace(/[^a-zA-Z0-9]/g, "-")`), and cuts a name over 200 to its first 200 plus
/// `-<hash>`: JS `Math.abs(hashCode).toString(36)` of the path, the Java string hash.
pub(crate) fn sanitize_claude_project_dir(abs_path: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    let nfc: String = abs_path.nfc().collect();
    let slug: String = nfc
        .encode_utf16()
        .map(|u| match char::from_u32(u32::from(u)) {
            Some(c) if c.is_ascii_alphanumeric() || c == '-' => c,
            _ => '-',
        })
        .collect();
    if slug.len() <= CLAUDE_PROJECT_DIR_MAX {
        return slug;
    }
    let hash = nfc
        .encode_utf16()
        .fold(0i32, |h, u| h.wrapping_mul(31).wrapping_add(i32::from(u)));
    format!(
        "{}-{}",
        &slug[..CLAUDE_PROJECT_DIR_MAX],
        to_base36(i64::from(hash).unsigned_abs())
    )
}

/// B332: Claude Code's longest project dir name before it cuts and appends a hash.
const CLAUDE_PROJECT_DIR_MAX: usize = 200;

fn to_base36(mut n: u64) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// B328: the cwd Claude Code records for a session started in `dir` - the path its transcript
/// folder name and every `cwd` field derive from. On Unix that is the REAL path: `getcwd()` returns
/// the physical directory, so a project registered at `/tmp/x` (macOS: `/tmp` -> `/private/tmp`)
/// is filed under `-private-tmp-x`. Falls back to `dir` as given when it cannot be resolved (folder
/// missing). B332 (MEASURED on Windows, Claude Code 2.1.316, one haiku turn each): a project opened
/// through a directory junction is filed under the junction's TARGET (`...-real-target`), while a
/// `subst` drive is kept as given (`Q:\` -> `Q--`) - Node's `fs.realpathSync`, which resolves links
/// component by component and never a drive mapping. So Windows resolves symlinks and junctions
/// per component ([`resolve_links`]); `canonicalize` would also resolve `subst` and add `\\?\`.
pub(crate) fn claude_cwd(dir: &std::path::Path) -> PathBuf {
    #[cfg(unix)]
    {
        std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf())
    }
    #[cfg(not(unix))]
    {
        resolve_links(dir)
    }
}

/// B332: `dir` with every symlink / junction among its components replaced by its target, the
/// rest kept as written (drive letters, `subst` drives, case). A target's `\\?\` prefix is dropped;
/// a relative target joins the link's parent. At most 32 links (a loop gives `dir` back as given).
#[cfg(not(unix))]
pub(crate) fn resolve_links(dir: &std::path::Path) -> PathBuf {
    use std::path::Component;
    let strip = |p: PathBuf| -> PathBuf {
        let s = p.to_string_lossy();
        match s.strip_prefix(r"\\?\UNC\") {
            Some(rest) => PathBuf::from(format!(r"\\{rest}")),
            None => s.strip_prefix(r"\\?\").map(PathBuf::from).unwrap_or(p),
        }
    };
    let mut pending: Vec<std::ffi::OsString> = Vec::new();
    let mut base = PathBuf::new();
    for c in dir.components() {
        match c {
            Component::Prefix(_) | Component::RootDir => base.push(c.as_os_str()),
            _ => pending.push(c.as_os_str().to_os_string()),
        }
    }
    pending.reverse();
    let mut hops = 0;
    while let Some(part) = pending.pop() {
        let next = base.join(&part);
        let is_link = std::fs::symlink_metadata(&next)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false);
        if !is_link {
            base = next;
            continue;
        }
        hops += 1;
        if hops > 32 {
            return dir.to_path_buf();
        }
        match std::fs::read_link(&next) {
            Ok(target) => {
                let target = strip(target);
                let resolved = if target.is_absolute() {
                    target
                } else {
                    base.join(target)
                };
                // the target's own components are walked again (a link inside a link)
                let mut parts: Vec<std::ffi::OsString> = Vec::new();
                base = PathBuf::new();
                for c in resolved.components() {
                    match c {
                        Component::Prefix(_) | Component::RootDir => base.push(c.as_os_str()),
                        _ => parts.push(c.as_os_str().to_os_string()),
                    }
                }
                for p in parts.into_iter().rev() {
                    pending.push(p);
                }
            }
            Err(_) => base = next,
        }
    }
    base
}

/// B328: [`claude_cwd`], lexical first: `dir` as given when `<projects_root>/<its slug>` exists,
/// [`claude_cwd`] only when it does not. `canonicalize` stats the project folder itself, and a
/// folder on a sleeping SMB / NFS mount would stall the caller (the history search runs on the
/// main thread); the lexical check touches only the local projects root. Sound on Unix because
/// Claude Code never writes the lexical name unless it equals the real one.
pub(crate) fn claude_cwd_in(projects_root: &std::path::Path, dir: &std::path::Path) -> PathBuf {
    if projects_root
        .join(sanitize_claude_project_dir(&dir.to_string_lossy()))
        .is_dir()
    {
        return dir.to_path_buf();
    }
    claude_cwd(dir)
}

/// B328: the `<projects_root>/<slug>` name Claude Code uses for a session started in `dir`
/// ([`claude_cwd_in`] then [`sanitize_claude_project_dir`]).
pub(crate) fn claude_project_slug_in(projects_root: &std::path::Path, dir: &std::path::Path) -> String {
    sanitize_claude_project_dir(&claude_cwd_in(projects_root, dir).to_string_lossy())
}

/// [`claude_project_slug_in`] against `~/.claude/projects` ([`claude_cwd`] when there is no home).
pub(crate) fn claude_project_slug(dir: &std::path::Path) -> String {
    match user_home() {
        Some(home) => claude_project_slug_in(&home.join(".claude").join("projects"), dir),
        None => sanitize_claude_project_dir(&claude_cwd(dir).to_string_lossy()),
    }
}

/// A session's transcript: `<projects_root>/<expected_slug>/<uuid>.jsonl` when it is there, else the
/// same file name under ANY project dir. Claude Code MOVES `<uuid>.jsonl` (history included) to the
/// new cwd's project dir on EnterWorktree / ExitWorktree (T1907), so the cwd slug alone loses it.
/// `None` = no project dir holds it.
pub(crate) fn locate_transcript(
    projects_root: &std::path::Path,
    expected_slug: &str,
    uuid: &str,
) -> Option<PathBuf> {
    let expected = projects_root.join(expected_slug).join(format!("{uuid}.jsonl"));
    if expected.is_file() {
        return Some(expected);
    }
    find_transcript(projects_root, uuid)
}

/// `<uuid>.jsonl` under any project dir of `projects_root` (the one hand scan for it).
pub(crate) fn find_transcript(projects_root: &std::path::Path, uuid: &str) -> Option<PathBuf> {
    let name = format!("{uuid}.jsonl");
    std::fs::read_dir(projects_root)
        .ok()?
        .flatten()
        .map(|d| d.path().join(&name))
        .find(|p| p.is_file())
}

/// A configured working_dir made absolute: absolute as-is; relative joined onto the repo root from,
/// in order, `CLAUDE_LAUNCHER_REPO_ROOT`, this identity's projects-root setting, an exe-dir / cwd
/// walk-up for `.git` or `agents.toml`.
pub(crate) fn resolve_working_dir(configured: &str) -> PathBuf {
    let p = PathBuf::from(configured);
    if p.is_absolute() {
        return normalize_lexically(&p);
    }
    // T328: an install under ~/AppData/Local finds no .git walking up from the exe, hence the
    // chain above (cwd walk-up last: an Explorer launch sometimes has the repo as cwd). Marker:
    // .git OR agents.toml.

    // 1. Env var override
    if let Ok(env_root) = std::env::var("CLAUDE_LAUNCHER_REPO_ROOT") {
        let root = PathBuf::from(&env_root);
        if root.exists() {
            log::info!(
                "resolve_working_dir: CLAUDE_LAUNCHER_REPO_ROOT={env_root} → {:?}",
                root.join(configured)
            );
            return normalize_lexically(&root.join(configured));
        }
        log::warn!("CLAUDE_LAUNCHER_REPO_ROOT={env_root} does not exist, ignoring");
    }

    // 2. the projects-root setting of this identity
    if let Some(root) = crate::projects_root::projects_root() {
        if root.exists() {
            log::info!(
                "resolve_working_dir: projects-root setting {} → {:?}",
                root.display(),
                root.join(configured)
            );
            return normalize_lexically(&root.join(configured));
        }
        log::warn!(
            "projects-root setting {} does not exist, ignoring",
            root.display()
        );
    }

    // 3+4. Walk up from exe dir, then cwd
    let candidates = [
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|p| p.to_path_buf())),
        std::env::current_dir().ok(),
    ];
    for start in candidates.into_iter().flatten() {
        let mut curr = start;
        loop {
            if curr.join(".git").exists() || curr.join("agents.toml").exists() {
                log::info!(
                    "resolve_working_dir: found marker at {curr:?} → {:?}",
                    curr.join(configured)
                );
                return normalize_lexically(&curr.join(configured));
            }
            match curr.parent() {
                Some(parent) => curr = parent.to_path_buf(),
                None => break,
            }
        }
    }
    log::warn!("resolve_working_dir: no .git/agents.toml found walking up from exe or cwd, using configured as-is: {configured:?}");
    normalize_lexically(&p)
}

/// The repo root that owns `start` (max 15 levels up). s837 point 24: a bundled GUI app's cwd owns no
/// `.git`, so callers that know the work's directory (the agent's) anchor here; the error names it.
pub(crate) fn find_repo_root_from(start: &std::path::Path) -> Result<std::path::PathBuf, String> {
    // T919: the MAIN worktree root first (see git_main_worktree_root); the walk-up is the fallback.
    // `create_worktree_for_agent` uses this resolver.
    if let Some(main_root) = git_main_worktree_root(start) {
        if main_root.join(".git").exists() {
            return Ok(main_root);
        }
    }
    let mut current = start;
    for _ in 0..15 {
        if current.join(".git").exists() {
            return Ok(current.to_path_buf());
        }
        match current.parent() {
            Some(p) => current = p,
            None => break,
        }
    }
    Err(format!(
        "repo root not found: no .git in {} or any of its parents",
        start.display()
    ))
}

/// Reject an identifier about to become ONE path component (slash-command names, session UUIDs, agent
/// ids): separators (`/` `\`), `..`, NUL, empty. Defence in depth: the UI lists real files.
pub(crate) fn reject_unsafe_component(value: &str, label: &str) -> Result<(), String> {
    if value.is_empty()
        || value.contains('/')
        || value.contains('\\')
        || value.contains("..")
        || value.contains('\0')
        // B273: on Windows `dir.join("C:x")` leaves `dir` (a drive-relative path).
        || value.contains(':')
    {
        return Err(format!("invalid {label}: {value:?}"));
    }
    Ok(())
}

/// B273: a path that would make a bare stat reach the network or a device: Windows UNC and
/// verbatim / device forms (`\\host\share`, `//host/share`, `\\?\...`, `\\.\...`), and on macOS the
/// autofs mounts (`/net/...`, `/Network/...`). Probing `\\attacker\s\a.txt` from a reply opens an SMB
/// session and leaks the NTLM hash with no click. `unix_autofs` picks the macOS rule so the
/// classifier is testable on either OS.
pub(crate) fn is_remote_path_for(raw: &str, unix_autofs: bool) -> bool {
    let t = raw.trim_start();
    let mut chars = t.chars();
    let is_sep = |c: Option<char>| matches!(c, Some('/') | Some('\\'));
    if is_sep(chars.next()) && is_sep(chars.next()) {
        return true;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if let Some(Component::Prefix(p)) = std::path::Path::new(t).components().next() {
            if matches!(
                p.kind(),
                Prefix::UNC(..) | Prefix::VerbatimUNC(..) | Prefix::Verbatim(..) | Prefix::DeviceNS(..)
            ) {
                return true;
            }
        }
    }
    if unix_autofs {
        let lower = t.to_ascii_lowercase();
        for root in ["/net", "/network"] {
            if lower == root || lower.starts_with(&format!("{root}/")) {
                return true;
            }
        }
    }
    false
}

/// [`is_remote_path_for`] with this OS's rules.
pub(crate) fn is_remote_path(raw: &str) -> bool {
    is_remote_path_for(raw, cfg!(not(windows)))
}

/// Refuse a webview-supplied path before any filesystem call touches it (see [`is_remote_path_for`]).
pub(crate) fn refuse_remote_path(raw: &str) -> Result<(), String> {
    if is_remote_path(raw) {
        return Err(format!("network and device paths are not opened: {raw}"));
    }
    Ok(())
}

#[cfg(test)]
mod path_tests {
    use super::{
        convert_msys_path, locate_transcript, normalize_lexically, reject_unsafe_component,
        sanitize_claude_project_dir, windows_exe_locations,
    };
    use std::path::Path;

    #[test]
    fn b561_windows_probes_every_exe_install_native_first() {
        let home = Path::new("/mock/profile");
        let local = Path::new("/mock/local");
        let got: Vec<String> = windows_exe_locations(home, Some(local))
            .iter()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .collect();
        assert_eq!(
            got,
            vec![
                "/mock/profile/.local/bin/claude.exe",
                "/mock/local/Microsoft/WinGet/Links/claude.exe",
                "/mock/local/Programs/claude/claude.exe",
                "/mock/profile/.claude/local/claude.exe",
                "/mock/profile/scoop/shims/claude.exe",
            ]
        );
        assert_eq!(
            windows_exe_locations(home, None).len(),
            3,
            "no local app data: the home ones only"
        );
    }

    /// T1907: EnterWorktree moved the transcript to the worktree's project dir; the expected slug
    /// wins while it holds the file, any other dir is the fallback, a missing uuid stays `None`.
    #[test]
    fn locate_transcript_finds_a_transcript_moved_to_another_project_dir() {
        let root = std::env::temp_dir().join(format!("t1907-locate-{}", uuid::Uuid::new_v4()));
        let (main, wt) = (root.join("C--repo"), root.join("C--repo--claude-worktrees-wt"));
        std::fs::create_dir_all(&main).unwrap();
        std::fs::create_dir_all(&wt).unwrap();
        std::fs::write(wt.join("u1.jsonl"), "{}\n").unwrap();
        assert_eq!(
            locate_transcript(&root, "C--repo", "u1"),
            Some(wt.join("u1.jsonl"))
        );
        std::fs::write(main.join("u1.jsonl"), "{}\n").unwrap();
        assert_eq!(
            locate_transcript(&root, "C--repo", "u1"),
            Some(main.join("u1.jsonl"))
        );
        assert_eq!(locate_transcript(&root, "C--repo", "u2"), None);
        std::fs::remove_dir_all(&root).ok();
    }

    // --- convert_msys_path (output is always a Windows-form String → portable assertions) ---

    #[test]
    fn msys_single_letter_root_to_windows() {
        assert_eq!(convert_msys_path("/c/work/x"), "C:\\work\\x");
        assert_eq!(convert_msys_path("/d/work/repo"), "D:\\work\\repo");
    }

    #[test]
    fn msys_cygdrive_form_to_windows() {
        assert_eq!(convert_msys_path("/cygdrive/c/foo"), "C:\\foo");
        assert_eq!(convert_msys_path("/cygdrive/d/work/repo"), "D:\\work\\repo");
    }

    #[test]
    fn msys_uppercases_drive_letter() {
        assert_eq!(convert_msys_path("/c/x"), "C:\\x");
        assert_eq!(convert_msys_path("/cygdrive/e/x"), "E:\\x");
    }

    #[test]
    fn msys_passes_through_non_msys() {
        // Windows-form, bare unix dir, and too-short / non-drive segments stay verbatim.
        assert_eq!(convert_msys_path("C:\\Windows"), "C:\\Windows");
        assert_eq!(convert_msys_path("/usr/bin"), "/usr/bin");
        assert_eq!(convert_msys_path("/c"), "/c"); // len < 3
        assert_eq!(convert_msys_path("/1/foo"), "/1/foo"); // non-alpha drive
        assert_eq!(convert_msys_path(""), "");
    }

    #[test]
    fn msys_incomplete_cygdrive_does_not_panic() {
        // No tail after the drive → falls through to verbatim, never panics.
        assert_eq!(convert_msys_path("/cygdrive/c"), "/cygdrive/c");
    }

    // --- normalize_lexically (use forward slashes — separators on both Win + Unix) ---

    #[test]
    fn normalize_collapses_parent_dir() {
        assert_eq!(normalize_lexically(Path::new("a/b/../c")), Path::new("a/c"));
    }

    #[test]
    fn normalize_drops_current_dir() {
        assert_eq!(normalize_lexically(Path::new("./x/./y")), Path::new("x/y"));
    }

    #[test]
    fn normalize_keeps_leading_parent_dir() {
        // Nothing to pop → a leading `..` is preserved verbatim.
        assert_eq!(normalize_lexically(Path::new("../Bare")), Path::new("../Bare"));
    }

    #[test]
    fn normalize_leaves_clean_path_unchanged() {
        assert_eq!(normalize_lexically(Path::new("a/b/c")), Path::new("a/b/c"));
    }

    #[test]
    #[cfg(windows)]
    fn normalize_absolute_windows_parent() {
        assert_eq!(
            normalize_lexically(Path::new("C:\\Repo\\..\\Bare")),
            Path::new("C:\\Bare")
        );
    }

    // --- sanitize_claude_project_dir (pure char map → portable) ---

    #[test]
    fn sanitize_replaces_non_alnum_dash() {
        // Mirrors claude-code's projects/<id> dir-name form: keep [A-Za-z0-9-], everything else → '-'.
        assert_eq!(
            sanitize_claude_project_dir("C:\\Repo\\projects\\alpha"),
            "C--Repo-projects-alpha"
        );
        assert_eq!(
            sanitize_claude_project_dir("/srv/claude/Repo"),
            "-srv-claude-Repo"
        );
        assert_eq!(
            sanitize_claude_project_dir("already-clean-123"),
            "already-clean-123"
        );
    }

    #[test]
    fn b332_sanitize_matches_claude_code_on_accents_and_long_names() {
        // MEASURED on Claude Code 2.1.310: a folder written with a decomposed accent (e + U+0301).
        assert_eq!(
            sanitize_claude_project_dir("/mock/cafe\u{301}-nfd"),
            "-mock-caf--nfd"
        );
        assert_eq!(
            sanitize_claude_project_dir("/mock/caf\u{e9}-nfd"),
            "-mock-caf--nfd"
        );
        // A character outside the BMP is two UTF-16 units, so two dashes (JS replace per unit).
        assert_eq!(sanitize_claude_project_dir("/mock/a\u{1F600}b"), "-mock-a--b");
        // MEASURED: a 358-char path was filed under its first 200 chars + "-5fkc6h", which is
        // `Math.abs(hashCode).toString(36)` of the path; the expectation below is that formula.
        let long = format!("/mock/long/L{}", "x".repeat(300));
        let got = sanitize_claude_project_dir(&long);
        assert_eq!(got.len(), 207);
        assert!(got.ends_with("-tv55kh"), "{got}");
        assert_eq!(&got[..200], &sanitize_claude_project_dir(&long[..200]));
    }

    #[test]
    fn accepts_legit_identifiers() {
        for ok in [
            "session-capture",
            "my-skill",
            "a1b2c3d4-e5f6-7890-abcd-ef1234567890", // uuid form
            "plain",
        ] {
            assert!(reject_unsafe_component(ok, "x").is_ok(), "should accept {ok:?}");
        }
    }

    #[test]
    fn rejects_traversal_and_separators() {
        for bad in [
            "",
            "..",
            "../../etc/passwd",
            "..\\..\\secret",
            "foo/bar",
            "foo\\bar",
            "a..b",
            "with\0nul",
            "C:x",
            "D:",
        ] {
            assert!(
                reject_unsafe_component(bad, "x").is_err(),
                "should reject {bad:?}"
            );
        }
    }

    #[test]
    fn b273_network_and_device_paths_are_remote() {
        use super::is_remote_path_for;
        for bad in [
            "\\\\attacker\\s\\a.txt",
            "//attacker/s/a.txt",
            "\\/attacker/s",
            "\\\\?\\UNC\\attacker\\s\\a.txt",
            "\\\\?\\C:\\x.txt",
            "\\\\.\\pipe\\x",
            "  \\\\attacker\\s",
        ] {
            assert!(
                is_remote_path_for(bad, false),
                "windows rules should refuse {bad:?}"
            );
            assert!(is_remote_path_for(bad, true), "mac rules should refuse {bad:?}");
        }
        for bad in ["/net/host/share/a.txt", "/Network/Servers/h/a", "/NET/h", "/net"] {
            assert!(is_remote_path_for(bad, true), "mac rules should refuse {bad:?}");
        }
        for ok in [
            "C:\\work\\a.txt",
            "C:/work/a.txt",
            "/opt/work/a.txt",
            "/network-notes/a.md",
            "/netflix/a",
            "src/a.ts",
            "a.txt",
        ] {
            assert!(
                !is_remote_path_for(ok, false),
                "windows rules should allow {ok:?}"
            );
            assert!(!is_remote_path_for(ok, true), "mac rules should allow {ok:?}");
        }
        assert!(super::refuse_remote_path("\\\\h\\s\\a").is_err());
        assert!(super::refuse_remote_path("C:\\a").is_ok());
    }
}

// --- T919: from inside a LINKED worktree the resolver returns the MAIN root. A real repo + worktree
// in a temp dir; `cwd` is a parameter, so this is parallel-safe. ---
#[cfg(test)]
mod git_worktree_root_tests {
    use super::git_main_worktree_root;

    fn git(args: &[&str], cwd: &std::path::Path) -> bool {
        std::process::Command::new("git")
            .args(args)
            .current_dir(cwd)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    // s837 point 24: the root comes from the work's directory, not the process cwd.
    #[test]
    fn repo_root_resolves_from_a_directory_inside_the_repo() {
        use super::find_repo_root_from;
        let base = std::env::temp_dir().join(format!("s837-root-{}-{}", std::process::id(), line!()));
        let _ = std::fs::remove_dir_all(&base);
        let main = base.join("main");
        let nested = main.join("projects").join("agent");
        std::fs::create_dir_all(&nested).expect("create nested dir");
        if !git(&["init", "-q"], &main) {
            eprintln!("skipping: git unavailable");
            let _ = std::fs::remove_dir_all(&base);
            return;
        }
        let got = find_repo_root_from(&nested).expect("resolver returned Err inside a repo");
        assert_eq!(
            std::fs::canonicalize(&got).expect("canonicalize got"),
            std::fs::canonicalize(&main).expect("canonicalize want"),
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    // Unknown is not silence: the failure says WHICH directory had no repo above it.
    #[test]
    fn repo_root_error_names_the_directory_it_checked() {
        use super::find_repo_root_from;
        let base = std::env::temp_dir().join(format!("s837-norepo-{}-{}", std::process::id(), line!()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).expect("create base dir");
        // A temp dir with no repo anywhere above it (skip if the temp tree happens to be in a repo).
        if let Ok(root) = find_repo_root_from(&base) {
            eprintln!("skipping: temp dir lives inside a repo at {root:?}");
            let _ = std::fs::remove_dir_all(&base);
            return;
        }
        let err = find_repo_root_from(&base).expect_err("expected an error outside a repo");
        assert!(
            err.contains(&base.display().to_string()),
            "error must name the checked path: {err}"
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn resolves_main_root_from_inside_a_linked_worktree() {
        // Unique temp base (no tempfile crate dep): pid + line! disambiguate parallel runs.
        let base = std::env::temp_dir().join(format!("t919-wt-{}-{}", std::process::id(), line!()));
        let _ = std::fs::remove_dir_all(&base);
        let main = base.join("main");
        std::fs::create_dir_all(&main).expect("create main dir");

        // git not installed → skip (the whole test needs git; don't false-fail a no-git env).
        if !git(&["init", "-q"], &main) {
            eprintln!("skipping: git unavailable");
            let _ = std::fs::remove_dir_all(&base);
            return;
        }
        // worktree add requires one commit; commit needs an identity.
        assert!(git(&["config", "user.email", "t@t"], &main));
        assert!(git(&["config", "user.name", "t"], &main));
        std::fs::write(main.join("f.txt"), "x").expect("write seed file");
        assert!(git(&["add", "."], &main));
        assert!(git(&["commit", "-qm", "init"], &main));

        // Add a LINKED worktree as a sibling of main.
        let linked = base.join("linked");
        assert!(
            git(&["worktree", "add", "-q", linked.to_str().unwrap()], &main),
            "git worktree add failed"
        );
        // Sanity: a linked worktree's `.git` is a FILE (the exact reason the .git walk-up bug exists).
        assert!(linked.join(".git").is_file(), "linked .git should be a file");

        // The resolver, called from INSIDE the linked worktree, must return the MAIN root.
        let got = git_main_worktree_root(&linked).expect("resolver returned None");
        let got_c = std::fs::canonicalize(&got).expect("canonicalize got");
        let want_c = std::fs::canonicalize(&main).expect("canonicalize want");
        assert_eq!(
            got_c, want_c,
            "expected MAIN worktree root, not the linked worktree"
        );

        let _ = std::fs::remove_dir_all(&base);
    }
}

#[cfg(test)]
mod lexical_and_sanitize_tests {
    use super::*;

    /// B328: a project registered through a symlink (macOS `/tmp` -> `/private/tmp`) gets the slug
    /// of its REAL path, the folder Claude Code writes the transcript into.
    #[cfg(unix)]
    #[test]
    fn a_symlinked_working_dir_gets_the_slug_of_its_real_path() {
        let root = std::env::temp_dir().join(format!("b328-slug-{}", uuid::Uuid::new_v4()));
        let real = root.join("real").join("alpha");
        std::fs::create_dir_all(&real).unwrap();
        let link = root.join("link");
        std::os::unix::fs::symlink(root.join("real"), &link).unwrap();
        let via_link = link.join("alpha");
        let canonical = std::fs::canonicalize(&real).unwrap();

        assert_eq!(claude_cwd(&via_link), canonical);
        assert_eq!(
            claude_project_slug(&via_link),
            sanitize_claude_project_dir(&canonical.to_string_lossy())
        );
        assert_eq!(claude_project_slug(&via_link), claude_project_slug(&real));
        assert_ne!(
            claude_project_slug(&via_link),
            sanitize_claude_project_dir(&via_link.to_string_lossy()),
            "the slug must not be the symlinked spelling"
        );
        std::fs::remove_dir_all(&root).ok();
    }

    /// B328 (review): lexical first. A `<projects>/<lexical slug>` folder that exists wins without a
    /// canonicalize; only when it is missing does the real path decide.
    #[cfg(unix)]
    #[test]
    fn the_lexical_slug_wins_when_its_folder_exists_else_the_real_path_decides() {
        let root = std::env::temp_dir().join(format!("b328-lex-{}", uuid::Uuid::new_v4()));
        let (projects, real) = (root.join("projects"), root.join("real-alpha"));
        std::fs::create_dir_all(&projects).unwrap();
        std::fs::create_dir_all(&real).unwrap();
        let link = root.join("alpha");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let canonical = std::fs::canonicalize(&real).unwrap();
        let lexical_slug = sanitize_claude_project_dir(&link.to_string_lossy());

        // No lexical folder: the real path's slug.
        assert_eq!(claude_cwd_in(&projects, &link), canonical);
        assert_eq!(
            claude_project_slug_in(&projects, &link),
            sanitize_claude_project_dir(&canonical.to_string_lossy())
        );
        // The lexical folder exists: taken as is.
        std::fs::create_dir_all(projects.join(&lexical_slug)).unwrap();
        assert_eq!(claude_cwd_in(&projects, &link), link);
        assert_eq!(claude_project_slug_in(&projects, &link), lexical_slug);
        std::fs::remove_dir_all(&root).ok();
    }

    /// B328 (review): the lexical branch never touches the project folder (a missing one here).
    #[test]
    fn the_lexical_branch_does_not_need_the_project_folder() {
        let projects = std::env::temp_dir().join(format!("b328-lex-mock-{}", uuid::Uuid::new_v4()));
        let mock = std::path::Path::new("/mock/projects/gamma");
        std::fs::create_dir_all(projects.join("-mock-projects-gamma")).unwrap();
        assert_eq!(claude_cwd_in(&projects, mock), mock);
        assert_eq!(claude_project_slug_in(&projects, mock), "-mock-projects-gamma");
        std::fs::remove_dir_all(&projects).ok();
    }

    /// B328: a folder that does not exist (deleted project) keeps the path as given.
    #[test]
    fn a_missing_working_dir_keeps_the_given_path() {
        let missing = std::env::temp_dir()
            .join(format!("b328-missing-{}", uuid::Uuid::new_v4()))
            .join("alpha");
        assert_eq!(claude_cwd(&missing), missing);
        assert_eq!(
            claude_project_slug(&missing),
            sanitize_claude_project_dir(&missing.to_string_lossy())
        );
        let mock = std::path::Path::new("/mock/projects/beta");
        assert_eq!(claude_project_slug(mock), "-mock-projects-beta");
    }

    #[test]
    fn resolve_working_dir_absolute_passes_through() {
        // An absolute path should come back unchanged regardless of cwd layout.
        let abs = if cfg!(windows) { "C:/Windows" } else { "/usr/local" };
        let resolved = resolve_working_dir(abs);
        assert_eq!(resolved, PathBuf::from(abs));
    }

    #[test]
    fn normalize_lexically_collapses_parent_dirs() {
        use crate::path::normalize_lexically;
        // The bare-lane case: a `../Bare` relative path joined onto the repo root must collapse
        // to a clean sibling-of-root cwd (not `…/Repo/../Bare`).
        let root = if cfg!(windows) { "C:/Repo" } else { "/Repo" };
        let joined = PathBuf::from(root).join("../Bare");
        let expected = if cfg!(windows) { "C:/Bare" } else { "/Bare" };
        assert_eq!(normalize_lexically(&joined), PathBuf::from(expected));

        // A path with no `.`/`..` is returned unchanged.
        let plain = PathBuf::from(root).join("projects/alpha");
        assert_eq!(normalize_lexically(&plain), plain);

        // A leading `..` (nothing to pop) is preserved verbatim.
        let leading = PathBuf::from("../Bare");
        assert_eq!(normalize_lexically(&leading), PathBuf::from("../Bare"));

        // A `.` (CurDir) component is dropped.
        assert_eq!(
            normalize_lexically(&PathBuf::from(root).join("./Bare")),
            PathBuf::from(root).join("Bare")
        );
    }

    // T569: the sanitiser matches claude-code (`_` and specials → `-`).
    #[test]
    fn sanitize_project_dir_replaces_underscore_and_specials() {
        // The regression: `_` MUST become `-` (was kept before → beta sessions invisible).
        assert_eq!(sanitize_claude_project_dir("beta"), "beta");
        assert_eq!(sanitize_claude_project_dir("projects/beta"), "projects-beta");
        assert_eq!(sanitize_claude_project_dir("a.b c:d\\e/f"), "a-b-c-d-e-f");
        // Alphanumerics + existing dashes are preserved.
        assert_eq!(
            sanitize_claude_project_dir("keeps-dash-and-Alnum123"),
            "keeps-dash-and-Alnum123"
        );
    }

    // T501: the worktree spawn cwd includes the agent's sub-folder (`compute_worktree_agent_path`).

    #[test]
    fn convert_msys_path_handles_edge_cases() {
        assert_eq!(convert_msys_path("/c/foo"), r"C:\foo");
        assert_eq!(convert_msys_path("/c/foo/bar/baz"), r"C:\foo\bar\baz");
        assert_eq!(convert_msys_path("/cygdrive/d/work"), r"D:\work");
        assert_eq!(convert_msys_path(r"C:\Windows"), r"C:\Windows"); // passthrough
        assert_eq!(convert_msys_path("/usr/bin"), "/usr/bin"); // no drive → passthrough
        assert_eq!(convert_msys_path(""), ""); // empty stays empty
        assert_eq!(convert_msys_path("/"), "/"); // single slash passthrough
                                                 // Defensive: a non-ASCII "drive letter" (a unicode char can be >1 byte)
                                                 // - it must pass through, not panic on .unwrap().
        assert_eq!(convert_msys_path("/cygdrive/é/foo"), "/cygdrive/é/foo");
        // A digit as the "drive letter" - not alphabetic, so passthrough.
        assert_eq!(convert_msys_path("/cygdrive/1/foo"), "/cygdrive/1/foo");
    }

    #[test]
    fn convert_msys_path_cases() {
        // /cygdrive/<letter>/… and /<letter>/… both normalise to Windows form.
        assert_eq!(convert_msys_path("/cygdrive/c/work/x"), "C:\\work\\x");
        assert_eq!(convert_msys_path("/c/foo/bar"), "C:\\foo\\bar");
        // Already-Windows + non-drive POSIX + relative paths pass through verbatim.
        assert_eq!(convert_msys_path("C:\\already"), "C:\\already");
        assert_eq!(convert_msys_path("/usr/bin"), "/usr/bin");
        assert_eq!(convert_msys_path("relative/p"), "relative/p");
    }

    #[test]
    fn sanitize_claude_project_dir_replaces_non_alnum() {
        // Every non [A-Za-z0-9-] char → '-' (incl. '_', no collapsing) — matches CC's scheme.
        assert_eq!(sanitize_claude_project_dir("beta"), "beta");
        assert_eq!(sanitize_claude_project_dir("D:/a/b"), "D--a-b");
        assert_eq!(sanitize_claude_project_dir("keep-dash"), "keep-dash");
        assert_eq!(sanitize_claude_project_dir("Abc123"), "Abc123");
    }
}

// ---------------------------------------------------------------------------------------------
// PATH enrichment for GUI-launched children (s703; s832 order). A Finder-launched .app gets the
// minimal system PATH; APPENDING the user toolchain dirs let /usr/bin/python3 (3.9) win over
// homebrew's (3.14) and hooks crashed. The login shell has homebrew FIRST, so the child does too.
// ---------------------------------------------------------------------------------------------

/// The toolchain dirs a GUI process cannot see, in the order the login shell has them.
fn enrich_candidates(home: Option<&std::path::Path>, include_cargo: bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(h) = home {
        out.push(h.join(".local").join("bin").display().to_string());
    }
    out.push("/opt/homebrew/bin".to_string());
    out.push("/usr/local/bin".to_string());
    if include_cargo {
        if let Some(h) = home {
            out.push(h.join(".cargo").join("bin").display().to_string());
        }
    }
    out
}

/// Pure core of the enrichment (`exists` injectable). A candidate already in `current` is MOVED to the
/// front, never duplicated; one whose dir does not exist is skipped.
pub(crate) fn enrich_path_with(
    current: &str,
    home: Option<&std::path::Path>,
    include_cargo: bool,
    exists: &dyn Fn(&str) -> bool,
) -> String {
    let mut front: Vec<String> = Vec::new();
    for cand in enrich_candidates(home, include_cargo) {
        if exists(&cand) && !front.contains(&cand) {
            front.push(cand);
        }
    }
    let mut out = front.clone();
    for entry in current.split(':') {
        if entry.is_empty() {
            continue;
        }
        if front.iter().any(|p| p == entry) {
            continue;
        }
        out.push(entry.to_string());
    }
    out.join(":")
}

/// Filesystem-backed wrapper used by the real spawn sites.
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn enrich_path(current: &str, home: Option<&std::path::Path>, include_cargo: bool) -> String {
    let known_places = enrich_path_with(current, home, include_cargo, &|p| {
        std::path::Path::new(p).is_dir()
    });
    #[cfg(unix)]
    if let Some(login) = crate::login_env::known().and_then(|e| e.path.as_deref()) {
        return login_path_first(login, &known_places);
    }
    known_places
}

/// The login shell's own order when it is known, then what it lacks of ours. Pure.
#[cfg(unix)]
fn login_path_first(login: &str, ours: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for entry in login.split(':').chain(ours.split(':')) {
        if !entry.is_empty() && !out.contains(&entry) {
            out.push(entry);
        }
    }
    out.join(":")
}

#[cfg(test)]
mod enrich_path_tests {
    use super::*;
    use std::path::PathBuf;

    fn all_exist(_p: &str) -> bool {
        true
    }

    /// T1785: the expectation is built with `Path::join` like the code (the build host's separator).
    fn under_home(home: &std::path::Path, dir: &str) -> String {
        home.join(dir).join("bin").display().to_string()
    }

    #[test]
    fn minimal_gui_path_puts_homebrew_before_usr_bin() {
        // The s832 measurement: the GUI child had /usr/bin first, so python3 was 3.9.
        let home = PathBuf::from("/opt/u");
        let out = enrich_path_with("/usr/bin:/bin:/usr/sbin:/sbin", Some(&home), false, &all_exist);
        assert_eq!(
            out,
            format!(
                "{}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                under_home(&home, ".local")
            )
        );
        let hb = out.split(':').position(|p| p == "/opt/homebrew/bin").unwrap();
        let ub = out.split(':').position(|p| p == "/usr/bin").unwrap();
        assert!(hb < ub, "homebrew must precede /usr/bin, got {out}");
    }

    #[cfg(unix)]
    #[test]
    fn the_login_shells_order_wins_and_nothing_stands_twice() {
        assert_eq!(
            login_path_first(
                "/n/v22/bin:/opt/homebrew/bin:/usr/bin",
                "/opt/homebrew/bin:/usr/bin:/bin"
            ),
            "/n/v22/bin:/opt/homebrew/bin:/usr/bin:/bin"
        );
    }

    #[test]
    fn already_homebrew_first_stays_equivalent_without_duplicates() {
        // A shell-launched child already has the right order — enrichment must be a no-op-ish
        // identity, and must not append a second /opt/homebrew/bin.
        let out = enrich_path_with("/opt/homebrew/bin:/usr/bin", None, false, &|p| {
            p == "/opt/homebrew/bin"
        });
        assert_eq!(out, "/opt/homebrew/bin:/usr/bin");
        assert_eq!(out.matches("/opt/homebrew/bin").count(), 1);
    }

    #[test]
    fn nonexistent_dir_is_not_added() {
        let home = PathBuf::from("/opt/u");
        let out = enrich_path_with("/usr/bin", Some(&home), true, &|p| p == "/opt/homebrew/bin");
        assert_eq!(out, "/opt/homebrew/bin:/usr/bin");
        assert!(!out.contains(".local/bin"));
        assert!(!out.contains(".cargo/bin"));
    }

    #[test]
    fn cargo_bin_is_included_only_for_the_build_lane() {
        let home = PathBuf::from("/opt/u");
        let cargo = under_home(&home, ".cargo");
        let with = enrich_path_with("/usr/bin", Some(&home), true, &all_exist);
        assert!(with.contains(&cargo), "{with}");
        let without = enrich_path_with("/usr/bin", Some(&home), false, &all_exist);
        assert!(!without.contains(".cargo"));
        // cargo sits after the generic toolchain dirs but still ahead of the inherited PATH.
        let idx_cargo = with.split(':').position(|p| p == cargo).unwrap();
        let idx_usr = with.split(':').position(|p| p == "/usr/bin").unwrap();
        assert!(idx_cargo < idx_usr);
    }

    #[test]
    fn empty_inherited_path_yields_just_the_candidates() {
        let out = enrich_path_with("", None, false, &all_exist);
        assert_eq!(out, "/opt/homebrew/bin:/usr/local/bin");
    }
}

/// B332: a project opened through a junction is filed by Claude Code under the junction's target
/// (MEASURED on Windows, 2.1.316); `claude_cwd` resolves it the same way, component by component.
#[cfg(all(test, windows))]
mod b332_junction_tests {
    use super::*;

    #[test]
    fn b332_a_junction_resolves_to_its_target_like_claude_code() {
        let root = std::env::temp_dir().join(format!("lc-b332-{}", std::process::id()));
        let real = root.join("real-target");
        let sub = real.join("inner");
        std::fs::create_dir_all(&sub).unwrap();
        let link = root.join("via-junction");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&real)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if made {
            assert_eq!(claude_cwd(&link), real);
            assert_eq!(claude_cwd(&link.join("inner")), sub);
            assert!(
                sanitize_claude_project_dir(&claude_cwd(&link).to_string_lossy()).ends_with("-real-target")
            );
        }
        // a plain folder is kept as written
        assert_eq!(claude_cwd(&real), real);
        let _ = std::fs::remove_dir(&link);
        let _ = std::fs::remove_dir_all(&root);
        assert!(made, "mklink /J was not available, the junction case did not run");
    }
}

#[cfg(test)]
mod b704_which_cache {
    use super::{cached_answer, WHICH_MISS_TTL};
    use std::time::{Duration, Instant};

    #[test]
    fn a_found_path_is_reused_while_it_exists() {
        let here = std::env::current_exe().unwrap();
        let now = Instant::now();
        assert_eq!(
            cached_answer(Some(&(Some(here.clone()), now - Duration::from_secs(3600))), now),
            Some(Some(here))
        );
        let gone = std::env::temp_dir().join("b704-no-such-program.exe");
        assert_eq!(
            cached_answer(Some(&(Some(gone), now)), now),
            None,
            "a vanished program is looked up again"
        );
    }

    #[test]
    fn a_miss_is_believed_for_a_minute() {
        let now = Instant::now();
        assert_eq!(
            cached_answer(Some(&(None, now - Duration::from_secs(5))), now),
            Some(None)
        );
        assert_eq!(cached_answer(Some(&(None, now - WHICH_MISS_TTL)), now), None);
        assert_eq!(cached_answer(None, now), None);
    }

    #[test]
    fn the_second_lookup_is_free() {
        let name = "b704-surely-not-a-program";
        let _ = super::which_cached(name);
        let at = Instant::now();
        assert!(!super::on_path_cached(name));
        assert!(
            at.elapsed() < Duration::from_millis(20),
            "a cached miss scanned PATH again"
        );
    }
}
