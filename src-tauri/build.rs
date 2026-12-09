use std::path::{Path, PathBuf};

#[path = "src/build_identifier.rs"]
mod build_identifier;

fn main() {
    copy_sidecar_conpty();
    embed_test_manifest();
    export_identifier();
    static_vc_runtime();
    tauri_build::build()
}

/// B595 (the RC's stranger test, 2026-11-21): a clean Windows without the VC++ Redistributable
/// refused to start the app ("VCRUNTIME140.dll was not found"). The tauri-build we lock (2.5.x)
/// links the VC runtime statically only when `STATIC_VCRUNTIME=true` is in its environment, which
/// the Tauri CLI used to set; CLI 2.12 moved to a config key this tauri-build does not read. Set
/// here, in the same process, it holds for every build path (the CLI, a bare `cargo build`, CI).
/// `release-bundle.mjs` refuses an exe that still imports the runtime DLL.
fn static_vc_runtime() {
    if std::env::var_os("STATIC_VCRUNTIME").is_none() {
        std::env::set_var("STATIC_VCRUNTIME", "true");
    }
}

/// B340: the app identifier this binary is built with, as `COORBIT_IDENTIFIER`
/// (`app_identity::IDENTIFIER`). The statusline shim runs as `<exe> --statusline-shim <uuid>`
/// before Tauri boots, so it cannot ask the app which identity it belongs to; the binary knows it
/// at compile time instead. The resolution (tested) is `src/build_identifier.rs`.
fn export_identifier() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=src/build_identifier.rs");
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    let base = std::fs::read_to_string("tauri.conf.json").expect("tauri.conf.json");
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let platform = build_identifier::platform_file(&target_os).and_then(|file| {
        let text = std::fs::read_to_string(file).ok()?;
        println!("cargo:rerun-if-changed={file}");
        Some(text)
    });
    let tauri_config = std::env::var("TAURI_CONFIG").ok();
    let identifier =
        build_identifier::resolve_identifier(&base, platform.as_deref(), tauri_config.as_deref())
            .expect("tauri.conf.json has no identifier");
    println!("cargo:rustc-env=COORBIT_IDENTIFIER={identifier}");
}

/// T1843 installer card 2: integration tests that build a mock Tauri app link comctl32's
/// `TaskDialogIndirect`, which exists only in Common-Controls v6. Without a manifest asking for v6
/// the test exe dies at load with STATUS_ENTRYPOINT_NOT_FOUND (0xc0000139). The app binaries get
/// their manifest from tauri-build; this covers the `tests/` targets only.
fn embed_test_manifest() {
    let msvc_windows = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc");
    let Some(out) = std::env::var_os("OUT_DIR").map(PathBuf::from) else {
        return;
    };
    if !msvc_windows {
        return;
    }
    let manifest = out.join("test-common-controls-v6.manifest");
    let xml = r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency><dependentAssembly>
    <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0"
      processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
  </dependentAssembly></dependency>
</assembly>
"#;
    if std::fs::write(&manifest, xml).is_ok() {
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-tests=/MANIFESTINPUT:{}", manifest.display());
    }
}

/// T1772: put the sidecar ConPTY (`vendor/conpty/`, see its README) next to the built binaries, so
/// `portable-pty` loads it instead of the system one. Windows x64 only; a missing vendor file
/// leaves the build on the system ConPTY (the launcher then types long text in slices).
fn copy_sidecar_conpty() {
    println!("cargo:rerun-if-changed=vendor/conpty");
    let windows_x64 = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("x86_64");
    if !windows_x64 {
        return;
    }
    // OUT_DIR = <target>/<profile>/build/<crate>-<hash>/out (Cargo before 1.100) or
    // <target>/<profile>/build/<crate>/<hash>/out (its new build-dir layout); the binaries live in
    // <target>/<profile>, the parent of the nearest `build` folder above OUT_DIR.
    let Some(profile_dir) = std::env::var_os("OUT_DIR").map(PathBuf::from).and_then(|out| {
        out.ancestors()
            .find(|a| a.file_name().is_some_and(|n| n == "build"))
            .and_then(Path::parent)
            .map(Path::to_path_buf)
    }) else {
        return;
    };
    for rel in ["conpty.dll", "x64/OpenConsole.exe"] {
        let from = Path::new("vendor/conpty").join(rel);
        if !from.is_file() {
            println!("cargo:warning=sidecar ConPTY file missing: {}", from.display());
            continue;
        }
        let to = profile_dir.join(rel);
        // B132 (2026-10-12): the destination is a rerun trigger too. A build after the running copy
        // was renamed aside (the build-trap rule, the in-app Rebuild) did not rerun this script - the
        // vendor folder had not changed - and left the release folder without the sidecar. Cargo
        // reruns a script whose watched file is missing, so a renamed-away copy comes back.
        println!("cargo:rerun-if-changed={}", to.display());
        if let Some(dir) = to.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        // A running launcher holds the files open; the copy it already has is the same one.
        if let Err(e) = std::fs::copy(&from, &to) {
            if !to.is_file() {
                println!(
                    "cargo:warning=could not copy {} -> {}: {e}",
                    from.display(),
                    to.display()
                );
            }
        }
    }
}
