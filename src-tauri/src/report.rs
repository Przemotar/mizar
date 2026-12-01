// T1847 - the Report action: a screenshot of the launcher window + the user's words + the pane's
// session context, written as ONE Markdown file and ONE PNG into a report folder.
//
// The launcher only WRITES the folder. Turning a report into a task is the job of whatever reads
// the folder (an agent that checks it at start-up, a human), so nothing here knows about tasks,
// agents' inboxes or any repository layout. The folder is built in, one for the whole launcher
// (owner request 2026-09-28, it replaced the per-agent `report_dir`): `reports/` in the launcher's
// own source checkout when there is one (its maintainer session reads that folder at start), else
// `reports/` in the app-data folder. See `report_folder`.
//
// The Markdown body is built by the frontend (`src/lib/report.ts`, unit-tested there): it owns the
// pane's conversation and state. This module owns what only the backend knows (version, the
// transcript file, the PTY host setting, the folder) and the file I/O.
//
// B5 (owner request 2026-09-28): the user may attach an image of their own (pasted or picked) in
// place of the capture; it goes through `report_use_image` into the same slot.
//
// Screenshot: the WHOLE launcher window's web content, not one pane. On Windows it is WebView2's
// own `CapturePreview` (the renderer's frame, so canvas and terminal content are included and no
// other window can cover it); `PrintWindow` on WebView2 returns incomplete frames and a screen
// grab photographs whatever is on top. A pane-only crop would need a decode + re-encode of the
// PNG; instead the report records the pane's rectangle inside the window. On macOS it is the
// WKWebView's own snapshot (B145, `capture_png` below: no Screen Recording, nothing on top can
// cover it); elsewhere there is no capture and the report says so.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

// The images the report will carry are held in `report_shots` (B607: several, by the dialog's id),
// so each crosses the IPC bridge once (to the dialog's preview) and not a second time on Save.

/// B81: the clip the report will carry - an animated PNG of the window, its frame count and length.
static LAST_CLIP: Mutex<Option<Clip>> = Mutex::new(None);

#[derive(Clone)]
pub(crate) struct Clip {
    pub apng: Vec<u8>,
    pub frames: usize,
    pub duration_ms: u64,
}

/// B81: the gap between two clip frames. B501 (report 2026-11-09-0919, his request): a PNG capture
/// of his 2560 x 1380 window took the whole 250 ms (20 frames in 5.2 s); a JPEG frame takes ~2.3x
/// less (measured), so 8 frames a second. A slower capture simply takes the next frame at once.
const CLIP_FRAME_MS: u64 = 125;

/// B81 - the frames (PNG bytes + the ms they were taken at) as ONE animated PNG: plays in any
/// browser and in the report viewer, and needs no encoder the build does not already carry (`png`
/// is in the tree through tauri). Every frame is normalised to 8-bit RGBA; a frame of another size
/// (the window was resized mid-clip) is left out. Each frame shows until the next one was taken.
pub(crate) fn build_apng(frames: &[(Vec<u8>, u64)]) -> Result<Clip, String> {
    struct Frame {
        rgba: Vec<u8>,
        at: u64,
    }
    let decode = |bytes: &[u8]| -> Result<(u32, u32, Vec<u8>), String> {
        // B501: a Windows clip frame is a JPEG (FF D8), the Mac's and a still capture's a PNG
        if bytes.starts_with(&[0xFF, 0xD8]) {
            let mut dec = jpeg_decoder::Decoder::new(std::io::Cursor::new(bytes));
            let pixels = dec.decode().map_err(|e| format!("decode: {e}"))?;
            let info = dec.info().ok_or("decode: a JPEG with no header")?;
            let rgba = match info.pixel_format {
                jpeg_decoder::PixelFormat::RGB24 => pixels
                    .chunks_exact(3)
                    .flat_map(|p| [p[0], p[1], p[2], 255])
                    .collect(),
                jpeg_decoder::PixelFormat::L8 => pixels.iter().flat_map(|&g| [g, g, g, 255]).collect(),
                other => return Err(format!("decode: a JPEG in {other:?}")),
            };
            return Ok((u32::from(info.width), u32::from(info.height), rgba));
        }
        let mut dec = png::Decoder::new(std::io::Cursor::new(bytes));
        dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = dec.read_info().map_err(|e| format!("decode: {e}"))?;
        let mut buf = vec![0u8; reader.output_buffer_size().ok_or("frame too large")?];
        let info = reader.next_frame(&mut buf).map_err(|e| format!("decode: {e}"))?;
        buf.truncate(info.buffer_size());
        let rgba = match info.color_type {
            png::ColorType::Rgba => buf,
            png::ColorType::Rgb => buf
                .chunks_exact(3)
                .flat_map(|p| [p[0], p[1], p[2], 255])
                .collect(),
            png::ColorType::GrayscaleAlpha => buf
                .chunks_exact(2)
                .flat_map(|p| [p[0], p[0], p[0], p[1]])
                .collect(),
            png::ColorType::Grayscale => buf.iter().flat_map(|&g| [g, g, g, 255]).collect(),
            png::ColorType::Indexed => return Err("decode: an indexed frame was not expanded".into()),
        };
        Ok((info.width, info.height, rgba))
    };
    let mut size: Option<(u32, u32)> = None;
    let mut kept: Vec<Frame> = Vec::new();
    for (bytes, at) in frames {
        let (w, h, rgba) = decode(bytes)?;
        if *size.get_or_insert((w, h)) != (w, h) {
            continue;
        }
        kept.push(Frame { rgba, at: *at });
    }
    let (w, h) = size.ok_or("no frames were captured")?;
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_animated(kept.len() as u32, 0)
            .map_err(|e| format!("encode: {e}"))?;
        let mut writer = enc.write_header().map_err(|e| format!("encode: {e}"))?;
        for (i, f) in kept.iter().enumerate() {
            let next = kept.get(i + 1).map(|n| n.at).unwrap_or(f.at + CLIP_FRAME_MS);
            let delay = next.saturating_sub(f.at).clamp(10, 60_000) as u16;
            writer
                .set_frame_delay(delay, 1000)
                .map_err(|e| format!("encode: {e}"))?;
            writer
                .write_image_data(&f.rgba)
                .map_err(|e| format!("encode: {e}"))?;
        }
        writer.finish().map_err(|e| format!("encode: {e}"))?;
    }
    let first = kept.first().map(|f| f.at).unwrap_or(0);
    let last = kept.last().map(|f| f.at + CLIP_FRAME_MS).unwrap_or(0);
    Ok(Clip {
        apng: out,
        frames: kept.len(),
        duration_ms: last.saturating_sub(first),
    })
}

/// The image types a user's own image may have: the file extension it is saved under.
pub(crate) fn image_ext(mime_or_ext: &str) -> Option<&'static str> {
    match mime_or_ext.trim().to_ascii_lowercase().as_str() {
        "png" | "image/png" => Some("png"),
        "jpg" | "jpeg" | "image/jpeg" => Some("jpg"),
        "webp" | "image/webp" => Some("webp"),
        "gif" | "image/gif" => Some("gif"),
        _ => None,
    }
}

/// The marker the frontend puts in the Screenshot section; `finalize_report` replaces it.
pub(crate) const SCREENSHOT_MARKER: &str = "<!-- screenshot -->";

/// The built-in report folder: `<launcher source checkout>/reports` when the launcher knows its
/// checkout (`rebuild::launcher_source_dir`, the same resolver the rebuild uses), else
/// `<app data>/reports`. The bool is true for the checkout. `reports/` is git-ignored there: the
/// files carry the user's words and paths.
pub(crate) fn report_folder(
    source_dir: Result<PathBuf, String>,
    app_data: Option<PathBuf>,
) -> Result<(PathBuf, bool), String> {
    match source_dir {
        Ok(src) => Ok((src.join("reports"), true)),
        Err(_) => app_data
            .map(|d| (d.join("reports"), false))
            .ok_or_else(|| "no launcher checkout and no app-data folder".to_string()),
    }
}

fn resolve_report_folder(app: &tauri::AppHandle) -> Result<(PathBuf, bool), String> {
    use tauri::Manager;
    report_folder(
        crate::rebuild::launcher_source_dir(app),
        app.path().app_data_dir().ok(),
    )
}

/// A file stem that is free in `dir` for the `.md` and every image type: `stem`, then `stem-2`...
pub(crate) fn free_stem(dir: &Path, stem: &str) -> String {
    let taken = |s: &str| {
        ["md", "png", "jpg", "webp", "gif", "json"]
            .iter()
            .any(|ext| dir.join(format!("{s}.{ext}")).exists() || dir.join(format!("{s}-1.{ext}")).exists())
            || dir.join(format!("{s}-clip.png")).exists()
    };
    if !taken(stem) {
        return stem.to_string();
    }
    (2..1000)
        .map(|n| format!("{stem}-{n}"))
        .find(|s| !taken(s))
        .unwrap_or_else(|| format!("{stem}-{}", uuid::Uuid::new_v4()))
}

/// Put the screenshot references where the frontend left the marker (or at the end, if the marker
/// is missing): an image link to each image next to the report (B607: numbered when there are
/// several), or a plain sentence when there is none.
pub(crate) fn finalize_report(markdown: &str, files: &[String]) -> String {
    let body = match files {
        [] => "No screenshot attached.".to_string(),
        [name] => format!("![Screenshot]({name})\n\nFile: `{name}` (next to this report)."),
        many => many
            .iter()
            .enumerate()
            .map(|(k, name)| {
                let n = k + 1;
                format!("### Screenshot {n}\n\n![Screenshot {n}]({name})\n\nFile: `{name}` (next to this report).")
            })
            .collect::<Vec<_>>()
            .join("\n\n"),
    };
    if markdown.contains(SCREENSHOT_MARKER) {
        markdown.replacen(SCREENSHOT_MARKER, &body, 1)
    } else {
        format!("{}\n\n## Screenshot\n\n{body}\n", markdown.trim_end())
    }
}

#[derive(serde::Serialize)]
pub(crate) struct ReportDir {
    dir: String,
    /// true = `reports/` in the launcher's source checkout; false = the app-data folder.
    in_checkout: bool,
}

/// The one report folder, for the Report dialog and Settings. Async: it reads the config files,
/// and a sync command would do that on the UI thread.
#[tauri::command]
pub(crate) async fn report_dir(app: tauri::AppHandle) -> Result<ReportDir, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (dir, in_checkout) = resolve_report_folder(&app)?;
        Ok(ReportDir {
            dir: dir.to_string_lossy().into_owned(),
            in_checkout,
        })
    })
    .await
    .map_err(|e| format!("report_dir: {e}"))?
}

/// B5: the user's own image (pasted or picked in the dialog). Raw bytes over IPC; the
/// `x-image-type` header carries its MIME type or extension, B607's `x-shot-id` the dialog's id for
/// it (absent = 0, the slot of the window capture, which it then replaces).
#[tauri::command]
pub(crate) async fn report_use_image(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the image as raw bytes".into());
    };
    let kind = request
        .headers()
        .get("x-image-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let ext = image_ext(kind).ok_or_else(|| format!("unsupported image type: {kind:?}"))?;
    if bytes.is_empty() {
        return Err("the image is empty".into());
    }
    let id = request
        .headers()
        .get("x-shot-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(0);
    crate::report_shots::put(id, bytes.clone(), ext)
}

#[derive(serde::Serialize)]
pub(crate) struct ReportFacts {
    version: String,
    /// The session's `<uuid>.jsonl`, or None when it does not exist (yet).
    transcript_path: Option<String>,
    /// Why there is no transcript path, verbatim.
    transcript_note: Option<String>,
    /// The `pty_host` value in `agents-config.yaml` (`direct` when unset).
    pty_host: String,
    /// T1856 row 10: the app log this run writes to, and its last lines (raw - the frontend
    /// redacts tokens before anything is written into the report).
    log_path: Option<String>,
    log_tail: Vec<String>,
    /// B642: the flight recorder's last minutes (none in a build without it).
    flight_tail: Vec<String>,
    /// B624: the view's start / ready / crash / freeze history (every build; raw - scrubbed by the page).
    view_history: Vec<String>,
}

/// T1856 row 10: how many log lines a report carries.
pub(crate) const REPORT_LOG_LINES: usize = 50;

/// The last `n` lines of the file at `path`, reading at most its last 256 KB (a log can be large;
/// fifty lines never need more). Missing or unreadable = no lines.
pub(crate) fn log_tail(path: &std::path::Path, n: usize) -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    const MAX: u64 = 256 * 1024;
    let Ok(mut f) = std::fs::File::open(path) else {
        return Vec::new();
    };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(MAX);
    if f.seek(SeekFrom::Start(start)).is_err() {
        return Vec::new();
    }
    let mut buf = Vec::new();
    if f.read_to_end(&mut buf).is_err() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&buf);
    let mut lines: Vec<&str> = text.lines().collect();
    // A read that starts mid-file starts mid-line: that first fragment is not a line.
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    let from = lines.len().saturating_sub(n);
    lines[from..].iter().map(|l| l.to_string()).collect()
}

/// What only the backend knows about the pane being reported.
#[tauri::command]
pub(crate) async fn report_facts(
    app: tauri::AppHandle,
    working_dir: Option<String>,
    session_id: Option<String>,
) -> Result<ReportFacts, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (transcript_path, transcript_note) = match (working_dir.as_deref(), session_id.as_deref()) {
            (Some(wd), Some(id)) if !wd.is_empty() && !id.is_empty() => {
                match crate::resume::transcript_path(wd, id) {
                    Ok(p) => (Some(p.to_string_lossy().into_owned()), None),
                    Err(e) => (None, Some(e)),
                }
            }
            _ => (None, Some("the pane has no session".to_string())),
        };
        // The log plugin's file: `<app log dir>/<package name>.log` (see app_log::rotate_plugin).
        let log_file = {
            use tauri::Manager;
            app.path()
                .app_log_dir()
                .ok()
                .map(|d| d.join(format!("{}.log", app.package_info().name)))
        };
        ReportFacts {
            version: app.package_info().version.to_string(),
            transcript_path,
            transcript_note,
            pty_host: crate::sessions::pty_host_name(crate::sessions::parse_pty_host(
                crate::agents::load_pty_host(&app).as_deref(),
            ))
            .to_string(),
            log_tail: log_file
                .as_deref()
                .map(|p| log_tail(p, REPORT_LOG_LINES))
                .unwrap_or_default(),
            flight_tail: log_file
                .as_deref()
                .and_then(|p| p.parent())
                .map(|d| crate::flight_recorder::tail_minutes(d, crate::flight_recorder::REPORT_MINUTES))
                .unwrap_or_default(),
            view_history: crate::view_history::dir_of(&app)
                .map(|d| crate::view_history::tail_in(&d, crate::view_history::REPORT_LINES))
                .unwrap_or_default(),
            log_path: log_file.map(|p| p.to_string_lossy().into_owned()),
        }
    })
    .await
    .map_err(|e| format!("report_facts: {e}"))
}

/// Capture the calling window as PNG bytes (raw binary over IPC, no base64) and keep a copy for
/// `write_report`. Async: the WebView2 completion arrives on the UI thread, which must stay free.
/// B607: no `id` = the dialog opens (nothing held any more; the capture is shot 0); an `id` = one
/// more capture, taken while the dialog stepped aside.
#[tauri::command]
pub(crate) async fn report_capture(
    window: tauri::WebviewWindow,
    id: Option<u32>,
) -> Result<tauri::ipc::Response, String> {
    if id.is_none() {
        crate::report_shots::clear()?;
    }
    let png = capture_png(&window).await?;
    if png.is_empty() {
        return Err("the capture returned no bytes".into());
    }
    crate::report_shots::put(id.unwrap_or(0), png.clone(), "png")?;
    Ok(tauri::ipc::Response::new(png))
}

/// B81 (owner request 2026-10-07): record the NEXT `seconds` of the window (default 5, at most 10)
/// as an animated PNG - for what a still frame does not show (a blink, a jump). The dialog hides
/// itself before calling this, so the clip shows the app. The clip is held for `write_report` and
/// returned for the dialog's preview.
#[tauri::command]
pub(crate) async fn report_record_clip(
    window: tauri::WebviewWindow,
    seconds: Option<u32>,
) -> Result<tauri::ipc::Response, String> {
    *LAST_CLIP.lock().map_err(|e| e.to_string())? = None;
    let length = std::time::Duration::from_secs(seconds.unwrap_or(5).clamp(1, 10) as u64);
    let started = std::time::Instant::now();
    let mut frames: Vec<(Vec<u8>, u64)> = Vec::new();
    while started.elapsed() < length {
        let tick = std::time::Instant::now();
        let frame = capture_clip_frame(&window).await?;
        frames.push((frame, tick.duration_since(started).as_millis() as u64));
        let gap = std::time::Duration::from_millis(CLIP_FRAME_MS);
        if let Some(rest) = gap.checked_sub(tick.elapsed()) {
            tokio::time::sleep(rest).await;
        }
    }
    let clip = tauri::async_runtime::spawn_blocking(move || build_apng(&frames))
        .await
        .map_err(|e| format!("clip: {e}"))??;
    let bytes = clip.apng.clone();
    *LAST_CLIP.lock().map_err(|e| e.to_string())? = Some(clip);
    Ok(tauri::ipc::Response::new(bytes))
}

/// B501: one frame of a clip. On Windows a JPEG (measured in Chromium at 2560 x 1380: PNG 114 ms,
/// JPEG 50 ms a frame, so the clip runs at ~8 frames a second instead of 4); elsewhere the PNG.
#[cfg(windows)]
async fn capture_clip_frame(window: &tauri::WebviewWindow) -> Result<Vec<u8>, String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG;
    capture_webview2(window, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG).await
}

#[cfg(not(windows))]
async fn capture_clip_frame(window: &tauri::WebviewWindow) -> Result<Vec<u8>, String> {
    capture_png(window).await
}

#[cfg(windows)]
pub(crate) async fn capture_png(window: &tauri::WebviewWindow) -> Result<Vec<u8>, String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
    capture_webview2(window, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG).await
}

#[cfg(windows)]
async fn capture_webview2(
    window: &tauri::WebviewWindow,
    format: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT,
) -> Result<Vec<u8>, String> {
    use webview2_com::CapturePreviewCompletedHandler;
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
    use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};

    fn read_all(stream: &IStream) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        let mut buf = vec![0u8; 64 * 1024];
        unsafe {
            stream
                .Seek(0, STREAM_SEEK_SET, None)
                .map_err(|e| format!("seek: {e}"))?;
            loop {
                let mut read = 0u32;
                let hr = stream.Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut read));
                if hr.is_err() {
                    return Err(format!("read: {hr:?}"));
                }
                if read == 0 {
                    break;
                }
                out.extend_from_slice(&buf[..read as usize]);
            }
        }
        Ok(out)
    }

    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    let tx_err = tx.clone();
    window
        .with_webview(move |wv| {
            let started = (|| -> Result<(), String> {
                unsafe {
                    let core = wv
                        .controller()
                        .CoreWebView2()
                        .map_err(|e| format!("CoreWebView2: {e}"))?;
                    let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)
                        .map_err(|e| format!("CreateStreamOnHGlobal: {e}"))?;
                    let held = stream.clone();
                    let done = tx.clone();
                    let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                        let _ = done.send(
                            result
                                .map_err(|e| format!("CapturePreview: {e}"))
                                .and_then(|_| read_all(&held)),
                        );
                        Ok(())
                    }));
                    core.CapturePreview(format, &stream, &handler)
                        .map_err(|e| format!("CapturePreview: {e}"))
                }
            })();
            if let Err(e) = started {
                let _ = tx_err.send(Err(e));
            }
        })
        .map_err(|e| format!("with_webview: {e}"))?;
    // The completion arrives on the UI thread; wait for it off every runtime thread.
    tauri::async_runtime::spawn_blocking(
        move || match rx.recv_timeout(std::time::Duration::from_secs(10)) {
            Ok(r) => r,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                Err("the capture did not finish within 10 s".into())
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                Err("the capture was dropped before it finished".into())
            }
        },
    )
    .await
    .map_err(|e| format!("capture wait: {e}"))?
}

/// B145 (report 2026-10-13 10:07): on macOS the report photographed the window with
/// `screencapture`, which needs the Screen Recording permission - without it the dialog showed the
/// raw refusal, and DESIGN.md forbids a permission prompt in a shipped feature. The app's own
/// WKWebView draws its contents to an image (`takeSnapshotWithConfiguration`) with no permission at
/// all, the same way Windows asks WebView2 for `CapturePreview` above. It is the app's content
/// only (no title bar), which is what a report is about.
#[cfg(target_os = "macos")]
pub(crate) async fn capture_png(window: &tauri::WebviewWindow) -> Result<Vec<u8>, String> {
    use block2::RcBlock;
    use objc2_app_kit::NSImage;
    use objc2_foundation::NSError;
    use objc2_web_kit::WKWebView;

    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    let tx_err = tx.clone();
    window
        .with_webview(move |wv| {
            let view = wv.inner() as *const WKWebView;
            // SAFETY: on macOS `inner()` is the window's live WKWebView, and this closure runs on
            // the main thread, where WebKit must be called.
            let Some(view) = (unsafe { view.as_ref() }) else {
                let _ = tx_err.send(Err("the window has no web view".into()));
                return;
            };
            let done = tx.clone();
            let handler = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                // SAFETY: WebKit hands either an image or an error, both valid for the call.
                let result = match unsafe { image.as_ref() } {
                    Some(image) => png_bytes(image),
                    None => Err(unsafe { error.as_ref() }
                        .map(|e| e.localizedDescription().to_string())
                        .unwrap_or_else(|| "the web view returned no image".into())),
                };
                let _ = done.send(result);
            });
            // SAFETY: a nil configuration = the whole visible web view; the block outlives the call
            // (WebKit copies it).
            unsafe { view.takeSnapshotWithConfiguration_completionHandler(None, &handler) };
        })
        .map_err(|e| format!("with_webview: {e}"))?;
    tauri::async_runtime::spawn_blocking(
        move || match rx.recv_timeout(std::time::Duration::from_secs(10)) {
            Ok(r) => r,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                Err("the capture did not finish within 10 s".into())
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                Err("the capture was dropped before it finished".into())
            }
        },
    )
    .await
    .map_err(|e| format!("capture wait: {e}"))?
}

/// B145: an NSImage as PNG bytes (its TIFF data through a bitmap rep - the AppKit way).
#[cfg(target_os = "macos")]
fn png_bytes(image: &objc2_app_kit::NSImage) -> Result<Vec<u8>, String> {
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep};
    use objc2_foundation::NSDictionary;
    let tiff = image
        .TIFFRepresentation()
        .ok_or("the snapshot has no image data")?;
    let rep = NSBitmapImageRep::imageRepWithData(&tiff).ok_or("the snapshot could not be read")?;
    // SAFETY: an empty property dictionary is a valid argument for every file type.
    let png =
        unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }
            .ok_or("the snapshot could not be encoded as PNG")?;
    Ok(png.to_vec())
}

#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) async fn capture_png(_window: &tauri::WebviewWindow) -> Result<Vec<u8>, String> {
    Err("screenshots are not supported on this platform yet".into())
}

#[derive(serde::Serialize)]
pub(crate) struct ReportWritten {
    md_path: String,
    /// B607: every screenshot written, in order.
    png_paths: Vec<String>,
    /// B81: the clip next to the report, when one was recorded and kept.
    clip_path: Option<String>,
    /// B691.8: the JSON attachment next to the report (the profiler's data), when one was given.
    json_path: Option<String>,
}

/// B81: the Clip section, after everything the frontend wrote.
pub(crate) fn append_clip(markdown: &str, clip: Option<(&str, usize, u64)>) -> String {
    match clip {
        Some((name, frames, ms)) => format!(
            "{}\n\n## Clip\n\n![Clip]({name})\n\nFile: `{name}` (next to this report): {frames} frames over {:.1} s, an animated PNG (plays in a browser).\n",
            markdown.trim_end(),
            ms as f64 / 1000.0
        ),
        None => markdown.to_string(),
    }
}

/// Write the report: `<dir>/<stem>.md`, the held screenshots `shots` names (B607: in the dialog's
/// order; one is `<dir>/<stem>.<png|jpg|webp|gif>`, several are `<stem>-1.<ext>`, `<stem>-2.<ext>`...),
/// and with `with_clip` the recorded clip as
/// `<dir>/<stem>-clip.png`, in the built-in folder (`report_folder`). The stem gets `-2`, `-3`...
/// when the name is taken, so a report never overwrites another. The held image and clip are
/// cleared only once the files are written, so a Save that failed can be retried with them.
#[tauri::command]
pub(crate) async fn write_report(
    app: tauri::AppHandle,
    stem: String,
    markdown: String,
    shots: Vec<u32>,
    with_clip: Option<bool>,
    attachment: Option<String>,
) -> Result<ReportWritten, String> {
    crate::path::reject_unsafe_component(&stem, "report name")?;
    let images = crate::report_shots::ordered(&shots)?;
    let clip = if with_clip.unwrap_or(false) {
        LAST_CLIP.lock().map_err(|e| e.to_string())?.clone()
    } else {
        None
    };
    let written = tauri::async_runtime::spawn_blocking(move || {
        let (dir, _) = resolve_report_folder(&app)?;
        write_report_files(
            &dir,
            &stem,
            &markdown,
            &images
                .iter()
                .map(|s| (s.bytes.as_slice(), s.ext))
                .collect::<Vec<_>>(),
            clip.as_ref(),
            attachment.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("write_report: {e}"))??;
    crate::report_shots::clear()?;
    *LAST_CLIP.lock().map_err(|e| e.to_string())? = None;
    Ok(written)
}

/// The I/O half of `write_report`, separate so it is testable against a temp folder.
pub(crate) fn write_report_files(
    dir: &Path,
    stem: &str,
    markdown: &str,
    images: &[(&[u8], &str)],
    clip: Option<&Clip>,
    attachment: Option<&str>,
) -> Result<ReportWritten, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let stem = free_stem(dir, stem);
    let write = |name: &str, bytes: &[u8]| -> Result<PathBuf, String> {
        let p = dir.join(name);
        std::fs::write(&p, bytes).map_err(|e| format!("Could not write {}: {e}", p.display()))?;
        Ok(p)
    };
    let names: Vec<String> = images
        .iter()
        .enumerate()
        .map(|(k, (_, ext))| match images.len() {
            1 => format!("{stem}.{ext}"),
            _ => format!("{stem}-{}.{ext}", k + 1),
        })
        .collect();
    let mut png_paths = Vec::new();
    for ((bytes, _), name) in images.iter().zip(&names) {
        png_paths.push(write(name, bytes)?.to_string_lossy().into_owned());
    }
    let clip_name = format!("{stem}-clip.png");
    let clip_path = match clip {
        Some(c) => Some(write(&clip_name, &c.apng)?),
        None => None,
    };
    // B691.8: the profiler's data beside the report, named after it and linked from it
    let json_name = format!("{stem}.json");
    let json_path = match attachment {
        Some(text) => Some(write(&json_name, text.as_bytes())?),
        None => None,
    };
    let md_path = dir.join(format!("{stem}.md"));
    let mut body = append_clip(
        &finalize_report(markdown, &names),
        clip.map(|c| (clip_name.as_str(), c.frames, c.duration_ms)),
    );
    if json_path.is_some() {
        body = format!(
            "{}\n\n## Attachment\n\nFile: `{json_name}` (next to this report): the profiler's data at that moment.\n",
            body.trim_end()
        );
    }
    std::fs::write(&md_path, body).map_err(|e| format!("Could not write {}: {e}", md_path.display()))?;
    log::info!("report written: {}", md_path.display());
    Ok(ReportWritten {
        md_path: md_path.to_string_lossy().into_owned(),
        png_paths,
        clip_path: clip_path.map(|p| p.to_string_lossy().into_owned()),
        json_path: json_path.map(|p| p.to_string_lossy().into_owned()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // B81: a frame as the capture writes it - a PNG of `w` x `h` in one colour.
    fn frame(w: u32, h: u32, rgb: [u8; 3], color: png::ColorType) -> Vec<u8> {
        let mut out = Vec::new();
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(color);
        enc.set_depth(png::BitDepth::Eight);
        let px: Vec<u8> = match color {
            png::ColorType::Rgb => (0..w * h).flat_map(|_| rgb).collect(),
            _ => (0..w * h).flat_map(|_| [rgb[0], rgb[1], rgb[2], 255]).collect(),
        };
        let mut writer = enc.write_header().unwrap();
        writer.write_image_data(&px).unwrap();
        writer.finish().unwrap();
        out
    }

    #[test]
    fn b81_frames_become_one_animated_png_and_an_odd_sized_frame_is_left_out() {
        let frames = vec![
            (frame(8, 4, [255, 0, 0], png::ColorType::Rgba), 0),
            (frame(8, 4, [0, 255, 0], png::ColorType::Rgb), 260),
            (frame(6, 4, [0, 0, 255], png::ColorType::Rgba), 500),
            (frame(8, 4, [0, 0, 255], png::ColorType::Rgba), 760),
        ];
        let clip = build_apng(&frames).unwrap();
        assert_eq!(clip.frames, 3, "the 6x4 frame (a resize mid-clip) is left out");
        assert_eq!(clip.duration_ms, 760 + CLIP_FRAME_MS);
        let dec = png::Decoder::new(std::io::Cursor::new(clip.apng.as_slice()));
        let reader = dec.read_info().unwrap();
        let info = reader.info();
        assert_eq!((info.width, info.height), (8, 4));
        let anim = info.animation_control().expect("an animated PNG");
        assert_eq!(anim.num_frames, 3);
        assert_eq!(anim.num_plays, 0, "it loops");
    }

    /// B501: a 4 x 2 JPEG (quality 90) of one red-ish colour, as WebView2 writes a clip frame.
    const JPEG_4X2: &[u8] = &[
        255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 255, 219, 0, 67, 0, 3, 2, 2,
        3, 2, 2, 3, 3, 3, 3, 4, 3, 3, 4, 5, 8, 5, 5, 4, 4, 5, 10, 7, 7, 6, 8, 12, 10, 12, 12, 11, 10, 11, 11,
        13, 14, 18, 16, 13, 14, 17, 14, 11, 11, 16, 22, 16, 17, 19, 20, 21, 21, 21, 12, 15, 23, 24, 22, 20,
        24, 18, 20, 21, 20, 255, 219, 0, 67, 1, 3, 4, 4, 5, 4, 5, 9, 5, 5, 9, 20, 13, 11, 13, 20, 20, 20, 20,
        20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20,
        20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 255, 192, 0, 17,
        8, 0, 2, 0, 4, 3, 1, 34, 0, 2, 17, 1, 3, 17, 1, 255, 196, 0, 31, 0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0,
        0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 255, 196, 0, 181, 16, 0, 2, 1, 3, 3, 2, 4, 3, 5,
        5, 4, 4, 0, 0, 1, 125, 1, 2, 3, 0, 4, 17, 5, 18, 33, 49, 65, 6, 19, 81, 97, 7, 34, 113, 20, 50, 129,
        145, 161, 8, 35, 66, 177, 193, 21, 82, 209, 240, 36, 51, 98, 114, 130, 9, 10, 22, 23, 24, 25, 26, 37,
        38, 39, 40, 41, 42, 52, 53, 54, 55, 56, 57, 58, 67, 68, 69, 70, 71, 72, 73, 74, 83, 84, 85, 86, 87,
        88, 89, 90, 99, 100, 101, 102, 103, 104, 105, 106, 115, 116, 117, 118, 119, 120, 121, 122, 131, 132,
        133, 134, 135, 136, 137, 138, 146, 147, 148, 149, 150, 151, 152, 153, 154, 162, 163, 164, 165, 166,
        167, 168, 169, 170, 178, 179, 180, 181, 182, 183, 184, 185, 186, 194, 195, 196, 197, 198, 199, 200,
        201, 202, 210, 211, 212, 213, 214, 215, 216, 217, 218, 225, 226, 227, 228, 229, 230, 231, 232, 233,
        234, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 255, 196, 0, 31, 1, 0, 3, 1, 1, 1, 1, 1, 1, 1,
        1, 1, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 255, 196, 0, 181, 17, 0, 2, 1, 2, 4, 4, 3,
        4, 7, 5, 4, 4, 0, 1, 2, 119, 0, 1, 2, 3, 17, 4, 5, 33, 49, 6, 18, 65, 81, 7, 97, 113, 19, 34, 50,
        129, 8, 20, 66, 145, 161, 177, 193, 9, 35, 51, 82, 240, 21, 98, 114, 209, 10, 22, 36, 52, 225, 37,
        241, 23, 24, 25, 26, 38, 39, 40, 41, 42, 53, 54, 55, 56, 57, 58, 67, 68, 69, 70, 71, 72, 73, 74, 83,
        84, 85, 86, 87, 88, 89, 90, 99, 100, 101, 102, 103, 104, 105, 106, 115, 116, 117, 118, 119, 120, 121,
        122, 130, 131, 132, 133, 134, 135, 136, 137, 138, 146, 147, 148, 149, 150, 151, 152, 153, 154, 162,
        163, 164, 165, 166, 167, 168, 169, 170, 178, 179, 180, 181, 182, 183, 184, 185, 186, 194, 195, 196,
        197, 198, 199, 200, 201, 202, 210, 211, 212, 213, 214, 215, 216, 217, 218, 226, 227, 228, 229, 230,
        231, 232, 233, 234, 242, 243, 244, 245, 246, 247, 248, 249, 250, 255, 218, 0, 12, 3, 1, 0, 2, 17, 3,
        17, 0, 63, 0, 240, 74, 40, 162, 191, 63, 63, 184, 15, 255, 217,
    ];

    #[test]
    fn b501_a_jpeg_frame_joins_the_clip_beside_a_png_one() {
        let frames = vec![
            (JPEG_4X2.to_vec(), 0),
            (frame(4, 2, [0, 255, 0], png::ColorType::Rgba), 125),
        ];
        let clip = build_apng(&frames).unwrap();
        assert_eq!(clip.frames, 2);
        assert_eq!(clip.duration_ms, 125 + CLIP_FRAME_MS);
        let dec = png::Decoder::new(std::io::Cursor::new(clip.apng.as_slice()));
        let mut reader = dec.read_info().unwrap();
        assert_eq!((reader.info().width, reader.info().height), (4, 2));
        let mut buf = vec![0u8; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut buf).unwrap();
        // the JPEG's colour survives (lossy: within a few levels of 200, 30, 40), fully opaque
        assert!(
            buf[0].abs_diff(200) < 8 && buf[1].abs_diff(30) < 8 && buf[2].abs_diff(40) < 8 && buf[3] == 255,
            "{:?}",
            &buf[..4]
        );
    }

    #[test]
    fn b81_no_frames_is_an_error_not_an_empty_file() {
        assert!(build_apng(&[]).is_err());
    }

    #[test]
    fn b81_the_clip_is_written_next_to_the_report_and_linked() {
        let dir = std::env::temp_dir().join(format!("lc-report-clip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let clip = build_apng(&[(frame(4, 4, [1, 2, 3], png::ColorType::Rgba), 0)]).unwrap();
        let written = write_report_files(&dir, "2026-10-07-0934-x", "# r", &[], Some(&clip), None).unwrap();
        let clip_path = written.clip_path.expect("a clip path");
        assert!(clip_path.ends_with("2026-10-07-0934-x-clip.png"));
        let md = std::fs::read_to_string(&written.md_path).unwrap();
        assert!(md.contains("## Clip\n\n![Clip](2026-10-07-0934-x-clip.png)"));
        assert!(md.contains("1 frames over 0.1 s")); // B501: one frame of CLIP_FRAME_MS (125 ms)
                                                     // The next report with the same name does not overwrite the clip.
        assert_eq!(free_stem(&dir, "2026-10-07-0934-x"), "2026-10-07-0934-x-2");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_log_tail_is_the_last_lines_and_nothing_for_a_missing_file() {
        let dir = std::env::temp_dir().join(format!("lc-report-log-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("app.log");
        let body: String = (1..=80).map(|i| format!("line {i}\n")).collect();
        std::fs::write(&p, body).unwrap();
        let tail = log_tail(&p, REPORT_LOG_LINES);
        assert_eq!(tail.len(), 50);
        assert_eq!(tail.first().map(String::as_str), Some("line 31"));
        assert_eq!(tail.last().map(String::as_str), Some("line 80"));
        assert!(log_tail(&dir.join("missing.log"), 50).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("lc-report-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn the_folder_is_the_checkout_reports_else_app_data() {
        let src = PathBuf::from("/src/launcher");
        let data = PathBuf::from("/data/app");
        assert_eq!(
            report_folder(Ok(src.clone()), Some(data.clone())).unwrap(),
            (src.join("reports"), true)
        );
        assert_eq!(
            report_folder(Err("no checkout".into()), Some(data.clone())).unwrap(),
            (data.join("reports"), false)
        );
        assert!(report_folder(Err("no checkout".into()), None).is_err());
    }

    #[test]
    fn own_image_types() {
        assert_eq!(image_ext("image/png"), Some("png"));
        assert_eq!(image_ext("JPEG"), Some("jpg"));
        assert_eq!(image_ext("image/webp"), Some("webp"));
        assert_eq!(image_ext("image/svg+xml"), None);
        assert_eq!(image_ext(""), None);
    }

    #[test]
    fn the_marker_becomes_an_image_link_or_a_sentence() {
        let md = format!("# R\n\n## Screenshot\n\n{SCREENSHOT_MARKER}\n");
        let with = finalize_report(&md, &["a.png".to_string()]);
        assert!(with.contains("![Screenshot](a.png)"));
        assert!(!with.contains(SCREENSHOT_MARKER));
        assert!(finalize_report(&md, &[]).contains("No screenshot attached."));
        // no marker: the section is appended instead of lost
        assert!(finalize_report("# R", &["b.png".to_string()]).ends_with("next to this report).\n"));
    }

    #[test]
    fn writes_both_files_and_never_overwrites() {
        let dir = tmp().join("nested");
        let first = write_report_files(
            &dir,
            "2026-09-23-1705-x",
            "# one",
            &[(&[1, 2, 3], "png")],
            None,
            None,
        )
        .unwrap();
        assert!(first.md_path.ends_with("2026-09-23-1705-x.md"));
        assert_eq!(std::fs::read(&first.png_paths[0]).unwrap(), vec![1, 2, 3]);
        let second = write_report_files(&dir, "2026-09-23-1705-x", "# two", &[], None, None).unwrap();
        assert!(second.md_path.ends_with("2026-09-23-1705-x-2.md"));
        assert!(second.png_paths.is_empty());
        assert!(std::fs::read_to_string(&first.md_path)
            .unwrap()
            .starts_with("# one"));
        // an own JPEG keeps its type, and a taken .jpg stem is skipped too
        let third =
            write_report_files(&dir, "2026-09-23-1705-y", "# three", &[(&[9], "jpg")], None, None).unwrap();
        assert!(third.png_paths[0].ends_with("2026-09-23-1705-y.jpg"));
        assert!(std::fs::read_to_string(&third.md_path)
            .unwrap()
            .contains("![Screenshot](2026-09-23-1705-y.jpg)"));
        let fourth = write_report_files(&dir, "2026-09-23-1705-y", "# four", &[], None, None).unwrap();
        assert!(fourth.md_path.ends_with("2026-09-23-1705-y-2.md"));
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    /// E8: two screenshots are written beside the .md, numbered, each linked in its own section;
    /// a later report with the same words never takes their names.
    #[test]
    fn e8_two_screenshots_are_written_beside_the_report() {
        let dir = tmp().join("two");
        let w = write_report_files(
            &dir,
            "2026-11-24-1107-x",
            &format!("# R\n\n## Screenshot\n\n{SCREENSHOT_MARKER}\n"),
            &[(&[1], "png"), (&[2], "jpg")],
            None,
            None,
        )
        .unwrap();
        assert_eq!(w.png_paths.len(), 2);
        assert!(w.png_paths[0].ends_with("2026-11-24-1107-x-1.png"));
        assert!(w.png_paths[1].ends_with("2026-11-24-1107-x-2.jpg"));
        assert_eq!(std::fs::read(&w.png_paths[1]).unwrap(), vec![2]);
        let md = std::fs::read_to_string(&w.md_path).unwrap();
        assert!(md.contains("### Screenshot 1\n\n![Screenshot 1](2026-11-24-1107-x-1.png)"));
        assert!(md.contains("### Screenshot 2\n\n![Screenshot 2](2026-11-24-1107-x-2.jpg)"));
        let again =
            write_report_files(&dir, "2026-11-24-1107-x", "# R2", &[(&[3], "png")], None, None).unwrap();
        // not "-2": that name is the first report's second shot
        assert!(again.md_path.ends_with("2026-11-24-1107-x-3.md"));
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    /// B691.8: the profiler's data is written beside its report, linked from it, and a later report
    /// of the same name never takes the JSON's name.
    #[test]
    fn b691_8_the_attachment_is_written_beside_the_report() {
        let dir = tmp().join("json");
        let w = write_report_files(
            &dir,
            "2026-11-28-2100-profiler-x",
            "# P",
            &[],
            None,
            Some("{\"format\":1}"),
        )
        .unwrap();
        let json = w.json_path.clone().unwrap();
        assert!(json.ends_with("2026-11-28-2100-profiler-x.json"));
        assert_eq!(std::fs::read_to_string(&json).unwrap(), "{\"format\":1}");
        assert!(std::fs::read_to_string(&w.md_path)
            .unwrap()
            .contains("File: `2026-11-28-2100-profiler-x.json`"));
        std::fs::remove_file(&w.md_path).unwrap();
        let again = write_report_files(&dir, "2026-11-28-2100-profiler-x", "# Q", &[], None, None).unwrap();
        assert!(again.md_path.ends_with("2026-11-28-2100-profiler-x-2.md"));
        assert!(again.json_path.is_none());
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }
}
