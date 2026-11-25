// COORBIT PATCH (B419 (2)) of tauri-plugin-single-instance 2.4.3 from crates.io
// (plugins-workspace commit cad301fc, plugins/single-instance), applied with [patch.crates-io] in
// src-tauri/Cargo.toml. What changed, and nothing else:
//   * macOS: the socket lived at a FIXED `/tmp/<identifier>_si.sock`. /tmp is shared by every user
//     of the Mac, so another user could create that socket first, receive the argv of every launch
//     and keep the app from starting. It now lives in the per-user temporary folder (0700): the
//     one `confstr(_CS_DARWIN_USER_TEMP_DIR)` names, which stays the same whatever `$TMPDIR` says
//     (Claude Code's sandbox and `sudo` change `$TMPDIR`, which would split instances); then
//     `$TMPDIR`; then upstream's `/tmp`, with a log line. Chosen by `socket_path_in` below - pure,
//     so it is unit-tested on every platform; the `confstr` call is macOS-only (macos.rs).
//   * `socket_path_in` is `pub` and `#[doc(hidden)]` so the app's tests reach it.
// Windows and Linux are untouched. Drop this patch when upstream ships an equivalent fix.

// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

//! Ensure a single instance of your tauri app is running.

#![doc(
    html_logo_url = "https://github.com/tauri-apps/tauri/raw/dev/app-icon.png",
    html_favicon_url = "https://github.com/tauri-apps/tauri/raw/dev/app-icon.png"
)]
#![cfg(not(any(target_os = "android", target_os = "ios")))]

use tauri::{plugin::TauriPlugin, AppHandle, Manager, Runtime};

#[cfg(target_os = "windows")]
#[path = "platform_impl/windows.rs"]
mod platform_impl;
#[cfg(target_os = "linux")]
#[path = "platform_impl/linux.rs"]
mod platform_impl;
#[cfg(target_os = "macos")]
#[path = "platform_impl/macos.rs"]
mod platform_impl;

#[cfg(feature = "semver")]
mod semver_compat;

/// COORBIT PATCH: where the macOS single-instance socket lives. `candidates` are folders in order
/// of preference (the per-user temp folder from `confstr`, then `$TMPDIR`); `name` the socket's file
/// name (`<identifier>_si.sock`). The first candidate that is absolute and keeps the whole path
/// within a Unix socket address (104 bytes on macOS, kept under 100 as upstream does) wins;
/// otherwise upstream's `/tmp` path, so the app still starts. Returns the path and the index of the
/// candidate used (`candidates.len()` = the `/tmp` fallback), so the caller can log a fallback.
#[doc(hidden)]
pub fn socket_path_in(
    candidates: &[Option<&std::ffi::OsStr>],
    name: &str,
) -> (std::path::PathBuf, usize) {
    for (i, dir) in candidates.iter().enumerate() {
        let Some(dir) = dir.and_then(|d| d.to_str()).filter(|d| d.starts_with('/')) else {
            continue;
        };
        let path = std::path::Path::new(dir).join(name);
        if path.as_os_str().len() < 100 {
            return (path, i);
        }
    }
    (std::path::Path::new("/tmp").join(name), candidates.len())
}

pub(crate) type SingleInstanceCallback<R> =
    dyn FnMut(&AppHandle<R>, Vec<String>, String) + Send + Sync + 'static;

pub fn init<R: Runtime, F: FnMut(&AppHandle<R>, Vec<String>, String) + Send + Sync + 'static>(
    f: F,
) -> TauriPlugin<R> {
    Builder::new().callback(f).build()
}

pub fn destroy<R: Runtime, M: Manager<R>>(manager: &M) {
    platform_impl::destroy(manager)
}

pub struct Builder<R: Runtime> {
    callback: Box<SingleInstanceCallback<R>>,
    dbus_id: Option<String>,
}

impl<R: Runtime> Default for Builder<R> {
    fn default() -> Self {
        Self {
            callback: Box::new(move |_app, _args, _| {
                #[cfg(feature = "deep-link")]
                if let Some(deep_link) = _app.try_state::<tauri_plugin_deep_link::DeepLink<R>>() {
                    deep_link.handle_cli_arguments(_args.iter());
                }
            }),
            dbus_id: None,
        }
    }
}

impl<R: Runtime> Builder<R> {
    pub fn new() -> Self {
        Default::default()
    }

    /// Function to call when a secondary instance was opened by the user and killed by the plugin.
    /// If the `deep-link` feature is enabled, the plugin triggers the deep-link plugin before executing the callback.
    pub fn callback<F: FnMut(&AppHandle<R>, Vec<String>, String) + Send + Sync + 'static>(
        mut self,
        mut f: F,
    ) -> Self {
        self.callback = Box::new(move |app, args, cwd| {
            #[cfg(feature = "deep-link")]
            if let Some(deep_link) = app.try_state::<tauri_plugin_deep_link::DeepLink<R>>() {
                deep_link.handle_cli_arguments(args.iter());
            }
            f(app, args, cwd)
        });
        self
    }

    /// Set a custom D-Bus ID, used on Linux. The plugin will append a `.SingleInstance` subname.
    /// For example `com.mycompany.myapp` will result in the plugin registering its D-Bus service on `com.mycompany.myapp.SingleInstance`.
    /// Usually you want the same base ID across all components in your app.
    ///
    /// Defaults to the app's bundle identifier set in tauri.conf.json.
    pub fn dbus_id(mut self, dbus_id: impl Into<String>) -> Self {
        self.dbus_id = Some(dbus_id.into());
        self
    }

    pub fn build(self) -> TauriPlugin<R> {
        platform_impl::init(
            self.callback,
            #[cfg(target_os = "linux")]
            self.dbus_id,
        )
    }
}
