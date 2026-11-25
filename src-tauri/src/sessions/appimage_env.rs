//! B614 (Linux): Mizar started as an AppImage runs with the AppImage runtime's variables, and a
//! `claude` it starts would inherit them: `APPIMAGE` / `APPDIR` / `ARGV0` / `OWD` say where the image
//! is mounted, and the AppRun prepends `$APPDIR/...` entries to library and plugin search paths
//! (`LD_LIBRARY_PATH`, `GDK_PIXBUF_MODULE_FILE`, `GIO_MODULE_DIR`, `PYTHONPATH`, ...). A tool Claude
//! Code runs (git, a compiler, Python) would then load the image's libraries instead of the system's.
//! Outside an AppImage (no `APPDIR`) nothing changes. Inside one: the four runtime variables go, and
//! every search-path variable keeps only its entries that are not under `$APPDIR`; one left empty goes.

/// The AppImage runtime's own variables.
const RUNTIME: [&str; 4] = ["APPIMAGE", "APPDIR", "ARGV0", "OWD"];

/// What the child gets instead: variables to set (cleaned path lists) and variables to remove.
#[cfg(test)]
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct AppImageFix {
    pub set: Vec<(String, String)>,
    pub remove: Vec<String>,
}

enum Entry {
    Keep,
    Set(String),
    Remove,
}

fn appdir_of(env: &[(String, String)]) -> Option<String> {
    env.iter()
        .find(|(k, _)| k == "APPDIR")
        .map(|(_, v)| v.trim_end_matches('/').to_string())
        .filter(|d| !d.is_empty())
}

fn fix_entry(appdir: &str, key: &str, value: &str) -> Entry {
    if RUNTIME.contains(&key) {
        return Entry::Remove;
    }
    let inside = |e: &str| e == appdir || e.starts_with(&format!("{appdir}/"));
    if !value.split(':').any(inside) {
        return Entry::Keep;
    }
    let kept: Vec<&str> = value.split(':').filter(|e| !e.is_empty() && !inside(e)).collect();
    if kept.is_empty() {
        Entry::Remove
    } else {
        Entry::Set(kept.join(":"))
    }
}

/// What the child's environment loses or gets instead (pure; the tests read it whole).
#[cfg(test)]
pub(crate) fn appimage_fix(env: &[(String, String)]) -> AppImageFix {
    let mut fix = AppImageFix::default();
    let Some(appdir) = appdir_of(env) else { return fix };
    for (key, value) in env {
        match fix_entry(&appdir, key, value) {
            Entry::Keep => {}
            Entry::Set(v) => fix.set.push((key.clone(), v)),
            Entry::Remove => fix.remove.push(key.clone()),
        }
    }
    fix
}

/// Clean the spawn's environment in place (each entry on its own: a PATH pushed twice keeps its
/// own order of precedence); returns the variables the child must not inherit from the OS env.
pub(crate) fn apply_appimage_fix(env: &mut Vec<(String, String)>) -> Vec<String> {
    let Some(appdir) = appdir_of(env) else {
        return Vec::new();
    };
    let mut removed = Vec::new();
    env.retain_mut(|(key, value)| match fix_entry(&appdir, key, value) {
        Entry::Keep => true,
        Entry::Set(v) => {
            *value = v;
            true
        }
        Entry::Remove => {
            removed.push(key.clone());
            false
        }
    });
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn e18_outside_an_appimage_nothing_changes() {
        let e = env(&[("LD_LIBRARY_PATH", "/opt/alpha/lib"), ("PATH", "/usr/bin")]);
        assert_eq!(appimage_fix(&e), AppImageFix::default());
    }

    #[test]
    fn e18_inside_one_the_runtime_variables_and_the_image_paths_go() {
        let e = env(&[
            ("APPDIR", "/tmp/.mount_MizarX1/"),
            ("APPIMAGE", "/mock/alpha/Mizar.AppImage"),
            ("ARGV0", "Mizar.AppImage"),
            ("OWD", "/mock/alpha"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_MizarX1/usr/lib:/opt/alpha/lib"),
            (
                "GDK_PIXBUF_MODULE_FILE",
                "/tmp/.mount_MizarX1/usr/lib/loaders.cache",
            ),
            ("PATH", "/tmp/.mount_MizarX1/usr/bin:/usr/bin"),
            ("HOME", "/mock/alpha"),
            ("XDG_DATA_DIRS", "/usr/share"),
        ]);
        let fix = appimage_fix(&e);
        assert_eq!(
            fix.remove,
            ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "GDK_PIXBUF_MODULE_FILE"]
        );
        assert_eq!(
            fix.set,
            env(&[("LD_LIBRARY_PATH", "/opt/alpha/lib"), ("PATH", "/usr/bin")]),
            "the user's own entries stay; an unrelated variable is untouched"
        );
    }

    #[test]
    fn e18_the_spawn_env_is_cleaned_in_place_and_the_os_copies_named() {
        let mut e = env(&[
            ("APPDIR", "/tmp/.mount_M"),
            ("PATH", "/tmp/.mount_M/usr/bin:/usr/bin"),
            ("PATH", "/opt/alpha/bin"),
        ]);
        let removed = apply_appimage_fix(&mut e);
        assert_eq!(removed, ["APPDIR"]);
        assert_eq!(e, env(&[("PATH", "/usr/bin"), ("PATH", "/opt/alpha/bin")]));
    }

    #[test]
    fn e18_a_sibling_folder_with_the_same_prefix_is_not_the_image() {
        let e = env(&[
            ("APPDIR", "/tmp/.mount_Mizar"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_MizarOther/lib"),
        ]);
        assert_eq!(appimage_fix(&e).set, Vec::<(String, String)>::new());
    }
}
