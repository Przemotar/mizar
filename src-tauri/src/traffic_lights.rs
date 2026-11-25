//! B154 / B155: the macOS traffic lights.
//!
//! The window has no top bar any more (B155 A4): the lights sit in the sidebar's first row, on the
//! same centre line as every pane header. That line is fixed - the sidebar's first row is 48 px
//! (centre 24) and a pane header is 32 px starting 6 px + 1 px border below the window edge (centre
//! 23-24) - so the position is a constant derived from it. `tauri.macos.conf.json` sets no
//! `trafficLightPosition` (B326, below; a test reads the config so it cannot come back).
//!
//! Why this module exists at all: macOS puts the buttons back where it wants them after a resize,
//! after leaving full screen and on some focus changes, and the app used to set the position once at
//! start. The owner saw them sit lower, "fix themselves", and turn black. The window events below
//! re-apply the position each time.
//!
//! B326 (Mac tester, round 3): two more resets. (1) Every window-title change (the attention count in
//! the title) makes AppKit lay the title bar out again and put the buttons back at its default
//! (centre ~15.8, 15.8); the title now goes through `set_window_title`, which re-applies right after.
//! (2) After a background launch they sat at the top edge (centre y ~7.8) until the first resize:
//! tao re-runs its own `trafficLightPosition` inset on every `drawRect` of its view and shrinks the
//! title-bar container to `button + y` = 32 pt, so our buttons (placed for a 48 pt bar) end up 8 pt
//! from the top. The config no longer sets `trafficLightPosition`; this module is the only owner.

// B196: the geometry is pure and its tests run on every platform; only macOS calls it, so elsewhere
// it is dead code by design (clippy on Windows refused it).
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

/// The vertical centre of the sidebar's first row and of the pane headers, in points from the
/// window's top edge.
pub const HEADER_CENTRE_Y: f64 = 24.0;
/// The lights' visual diameter (AppKit's standard window buttons).
pub const LIGHT_DIAMETER: f64 = 12.0;
/// The close button's distance from the window's left edge.
pub const LIGHT_X: f64 = 16.0;

/// The inset for lights centred on `centre_y`: x from the left edge, y from the top edge to the top
/// of the lights.
pub fn light_position(centre_y: f64, diameter: f64, x: f64) -> (f64, f64) {
    (x, (centre_y - diameter / 2.0).max(0.0))
}

/// The position this app uses.
pub fn app_light_position() -> (f64, f64) {
    light_position(HEADER_CENTRE_Y, LIGHT_DIAMETER, LIGHT_X)
}

/// Re-apply the lights' position after the window events that make macOS reset it. Only the main
/// window carries the overlay title bar.
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    #[cfg(target_os = "macos")]
    {
        use tauri::WindowEvent;
        if window.label() != "main" {
            return;
        }
        match event {
            WindowEvent::Resized(_)
            | WindowEvent::Focused(_)
            | WindowEvent::ScaleFactorChanged { .. }
            | WindowEvent::ThemeChanged(_) => {
                apply(window);
                // Leaving full screen animates; AppKit lays the buttons out again at the END of the
                // animation, after the resize events. ONE pending re-apply (review finding 4: it was a
                // thread per resize event) runs once the resizes have been quiet for SETTLE_MS.
                if matches!(event, WindowEvent::Resized(_)) {
                    schedule_settled_apply(window);
                }
            }
            _ => {}
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, event);
    }
}

/// How long the resizes must be quiet before the settled re-apply runs.
pub const SETTLE_MS: u64 = 400;

/// Is the settled re-apply due? `last` = the newest resize, `now` - both in ms.
pub fn settled(last_resize_ms: u64, now_ms: u64) -> bool {
    now_ms.saturating_sub(last_resize_ms) >= SETTLE_MS
}

#[cfg(target_os = "macos")]
fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// One pending timer at most: every resize (or title change) moves the deadline; the single waiting
/// thread re-applies once on the main thread when they have stopped.
#[cfg(target_os = "macos")]
fn schedule_settled_apply(window: &tauri::Window) {
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    static LAST_RESIZE: AtomicU64 = AtomicU64::new(0);
    static PENDING: AtomicBool = AtomicBool::new(false);
    LAST_RESIZE.store(now_ms(), Ordering::Relaxed);
    if PENDING.swap(true, Ordering::AcqRel) {
        return; // a timer is already waiting; it reads the new deadline
    }
    let w = window.clone();
    std::thread::spawn(move || {
        while !settled(LAST_RESIZE.load(Ordering::Relaxed), now_ms()) {
            std::thread::sleep(std::time::Duration::from_millis(SETTLE_MS / 4));
        }
        PENDING.store(false, Ordering::Release);
        let w2 = w.clone();
        let _ = w.run_on_main_thread(move || apply(&w2));
    });
}

/// B326: the window title, set from the frontend (the attention count). On macOS a title change
/// makes AppKit lay the title bar out again and reset the lights, so the title is set here and the
/// lights re-applied in the same main-thread turn; elsewhere this is the plain `set_title` the
/// frontend used to call. Main window only, like `core:window:allow-set-title` (B220).
#[tauri::command]
pub fn set_window_title(window: tauri::Window, title: String) -> Result<(), String> {
    if !may_set_title(window.label()) {
        return Err(format!("window '{}' does not set its title", window.label()));
    }
    #[cfg(target_os = "macos")]
    let result = {
        let w = window.clone();
        window.run_on_main_thread(move || retitle(&w, &title))
    };
    #[cfg(not(target_os = "macos"))]
    let result = window.set_title(&title);
    result.map_err(|e| e.to_string())
}

/// B220 / B326: only the main window carries the attention title (and the overlay title bar).
pub fn may_set_title(label: &str) -> bool {
    label == "main"
}

/// Set the title synchronously (tao's `set_title` defers it to a later main-queue turn, which would
/// land AFTER a re-apply), run the layout pass it schedules now, then put the lights back - and once
/// more when things have settled, in case AppKit lays the bar out again at display time.
#[cfg(target_os = "macos")]
fn retitle(window: &tauri::Window, title: &str) {
    let ptr = match window.ns_window() {
        Ok(p) if !p.is_null() => p,
        _ => {
            // No NSWindow handle: the title still changes, through tao (the lights stay as they are).
            let _ = window.set_title(title);
            return;
        }
    };
    // SAFETY: `ns_window` is the live NSWindow of this Tauri window; this runs on the main thread
    // (`run_on_main_thread`), which AppKit requires.
    unsafe {
        let ns = &*(ptr as *const objc2_app_kit::NSWindow);
        ns.setTitle(&objc2_foundation::NSString::from_str(title));
        if let Some(theme_frame) = ns.contentView().and_then(|v| v.superview()) {
            theme_frame.layoutSubtreeIfNeeded();
        }
    }
    apply(window);
    schedule_settled_apply(window);
}

/// B326: after every page load of the main window, put the lights back. The first load follows the
/// first show - which a background launch makes without focus, so no Focused event re-applies; a
/// reload is one more harmless re-apply.
pub fn on_page_load(webview: &tauri::Webview) {
    #[cfg(target_os = "macos")]
    {
        let window = webview.window();
        if window.label() != "main" {
            return;
        }
        let w = window.clone();
        let _ = window.run_on_main_thread(move || {
            apply(&w);
            schedule_settled_apply(&w);
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = webview;
    }
}

/// Move the three buttons to the app's position. Must run on the main thread (window events do).
#[cfg(target_os = "macos")]
pub fn apply(window: &tauri::Window) {
    // In full screen the system owns the title bar (it slides in from the top); leave it alone.
    if window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let Ok(ptr) = window.ns_window() else { return };
    if ptr.is_null() {
        return;
    }
    let (x, y) = app_light_position();
    // SAFETY: `ns_window` is the live NSWindow of this Tauri window, and window events are
    // delivered on the main thread, which AppKit requires.
    unsafe { inset(&*(ptr as *const objc2_app_kit::NSWindow), x, y) }
}

/// Place the three buttons with their centre on `HEADER_CENTRE_Y`.
///
/// B165 (owner screenshot 2026-10-13 19:55: the lights sat higher than the sidebar's buttons).
/// MEASURED on macOS 26 with a bare AppKit window of the same style (a Swift probe): tao's
/// `inset_traffic_lights` arithmetic - grow the title-bar container to `button + y` and leave each
/// button's own `origin.y` - moves nothing any more; the buttons stayed at their default centre,
/// 16 pt from the top, which is what `trafficLightPosition` and the B154 re-apply both produced (and
/// tao kept re-running that inset on every draw - B326 - so the config no longer sets it).
/// Setting the title bar's height AND each button's `origin.y` puts the centre on 24 and survives a
/// focus change; a resize resets it, and `on_window_event` re-applies after every resize.
#[cfg(target_os = "macos")]
unsafe fn inset(window: &objc2_app_kit::NSWindow, x: f64, _y: f64) {
    use objc2_app_kit::{NSView, NSWindowButton};
    let Some(close) = window.standardWindowButton(NSWindowButton::CloseButton) else {
        return;
    };
    let Some(mini) = window.standardWindowButton(NSWindowButton::MiniaturizeButton) else {
        return;
    };
    let Some(zoom) = window.standardWindowButton(NSWindowButton::ZoomButton) else {
        return;
    };
    let Some(title_bar) = close.superview() else {
        return;
    };
    let Some(container) = title_bar.superview() else {
        return;
    };

    let bar_h = 2.0 * HEADER_CENTRE_Y;
    let mut bar = NSView::frame(&container);
    bar.size.height = bar_h;
    bar.origin.y = window.frame().size.height - bar_h;
    container.setFrame(bar);
    let mut tb = NSView::frame(&title_bar);
    tb.size.height = bar_h;
    tb.origin.y = 0.0;
    title_bar.setFrame(tb);

    let flipped = title_bar.isFlipped();
    let close_rect = NSView::frame(&close);
    let spacing = NSView::frame(&mini).origin.x - close_rect.origin.x;
    for (i, button) in [close, mini, zoom].iter().enumerate() {
        let mut r = NSView::frame(button);
        r.origin.x = x + i as f64 * spacing;
        r.origin.y = button_origin_y(bar_h, HEADER_CENTRE_Y, r.size.height, flipped);
        button.setFrameOrigin(r.origin);
    }
}

/// A button's `origin.y` inside a title bar `bar_h` tall so that its centre is `centre` below the
/// window's top edge. AppKit's title bar is not flipped (origin at the bottom), measured.
pub fn button_origin_y(bar_h: f64, centre: f64, button_h: f64, flipped: bool) -> f64 {
    if flipped {
        centre - button_h / 2.0
    } else {
        bar_h - centre - button_h / 2.0
    }
}

// ---------------------------------------------------------------------------------------------
// B349 (a): where the lights actually ARE. B154 / B165 / B326 were each found by the owner's eye;
// nothing measured the result. The UI driver's `traffic-lights` verb reads the three buttons'
// frames off the live NSWindow (`measure`, main thread) and `check_lights` (pure) says whether
// their centres sit on the header line `apply` aims for.
// ---------------------------------------------------------------------------------------------

/// How far, in points, a light's centre may sit from `HEADER_CENTRE_Y` and still pass. AppKit lays
/// frames out on whole or half points; the misses this check exists for were 8 pt (B165: centre 16)
/// and 16 pt (B326: centre ~7.8) off.
pub const CENTRE_TOLERANCE: f64 = 0.5;

/// A rectangle in points.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Frame {
    pub fn centre_y(&self) -> f64 {
        self.y + self.h / 2.0
    }
}

/// `rect`, given in a view's own coordinates (`bounds` of that view, `flipped` = its y grows
/// downward), as top-left-origin coordinates of that view: y measured DOWN from its top edge, the
/// way the web view's CSS pixels run. AppKit views are not flipped unless they say so.
pub fn top_left(rect: Frame, bounds: Frame, flipped: bool) -> Frame {
    let y = if flipped {
        rect.y - bounds.y
    } else {
        (bounds.y + bounds.h) - (rect.y + rect.h)
    };
    Frame {
        x: rect.x - bounds.x,
        y,
        w: rect.w,
        h: rect.h,
    }
}

/// One standard window button as measured: `frame` in window-content points, top-left origin
/// (`None` = the window has no such button).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Button {
    pub name: &'static str,
    pub frame: Option<Frame>,
    /// Not drawn: the button or one of its ancestors (the title bar, its container) is hidden.
    pub hidden: bool,
    /// `frame.centre_y()`, carried so a reader does not have to add half a height in their head.
    pub centre_y: Option<f64>,
}

impl Button {
    pub fn new(name: &'static str, frame: Option<Frame>, hidden: bool) -> Self {
        Self {
            name,
            frame,
            hidden,
            centre_y: frame.map(|f| f.centre_y()),
        }
    }
}

/// What `measure` reads off one NSWindow.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct LightsReading {
    pub label: String,
    /// In native full screen the system owns the title bar (it slides in from the top) and `apply`
    /// leaves the buttons alone; their frames are reported but not judged.
    pub fullscreen: bool,
    /// The window's frame in screen points, AppKit's origin (bottom-left of the primary screen).
    pub window_frame: Frame,
    /// The content view's size in points (with the overlay title bar: the whole window).
    pub content_size: (f64, f64),
    /// The window's height minus `contentLayoutRect`'s: the strip AppKit counts as title bar.
    pub title_bar_height: f64,
    /// The buttons' container (NSTitlebarContainerView) height: `apply` sets 48; tao's draw-time
    /// inset shrank it to 32 in B326.
    pub title_bar_container_height: Option<f64>,
    /// close, miniaturize, zoom - in that order.
    pub buttons: Vec<Button>,
}

/// The verdict of `check_lights`: `"pass" | "fail" | "skipped"`, and why.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct LightsCheck {
    pub verdict: &'static str,
    pub expected_centre_y: f64,
    pub tolerance: f64,
    pub problems: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped_because: Option<String>,
}

/// Do the lights sit where `apply` puts them? Every button present and shown, each centre within
/// `tolerance` of `expected_centre_y`, and close / miniaturize / zoom left to right. Only the main
/// window places its lights (`on_window_event`), and full screen belongs to the system: both are
/// `skipped`, never a pass.
pub fn check_lights(
    label: &str,
    fullscreen: bool,
    buttons: &[Button],
    expected_centre_y: f64,
    tolerance: f64,
) -> LightsCheck {
    let mut verdict = LightsCheck {
        verdict: "pass",
        expected_centre_y,
        tolerance,
        problems: Vec::new(),
        skipped_because: None,
    };
    let skip = |mut v: LightsCheck, why: String| {
        v.verdict = "skipped";
        v.skipped_because = Some(why);
        v
    };
    if label != "main" {
        return skip(
            verdict,
            format!("window '{label}': only the main window places its lights"),
        );
    }
    if fullscreen {
        return skip(
            verdict,
            "native full screen: the system owns the title bar".to_string(),
        );
    }
    for name in ["close", "miniaturize", "zoom"] {
        let Some(b) = buttons.iter().find(|b| b.name == name) else {
            verdict.problems.push(format!("{name}: not measured"));
            continue;
        };
        let Some(frame) = b.frame else {
            verdict
                .problems
                .push(format!("{name}: the window has no such button"));
            continue;
        };
        if b.hidden {
            verdict.problems.push(format!("{name}: hidden"));
        }
        let centre = frame.centre_y();
        if (centre - expected_centre_y).abs() > tolerance {
            verdict.problems.push(format!(
                "{name}: centre y {centre:.2}, expected {expected_centre_y:.2} (+-{tolerance})"
            ));
        }
    }
    let xs: Vec<f64> = ["close", "miniaturize", "zoom"]
        .iter()
        .filter_map(|n| buttons.iter().find(|b| b.name == *n).and_then(|b| b.frame))
        .map(|f| f.x)
        .collect();
    if xs.len() == 3 && !(xs[0] < xs[1] && xs[1] < xs[2]) {
        verdict.problems.push(format!(
            "order: close / miniaturize / zoom at x {:.1} / {:.1} / {:.1}, not left to right",
            xs[0], xs[1], xs[2]
        ));
    }
    if !verdict.problems.is_empty() {
        verdict.verdict = "fail";
    }
    verdict
}

/// The `traffic-lights` verb's answer for one reading, with the check against this app's header
/// line. Pure: the driver measures, this shapes.
pub fn lights_payload(reading: &LightsReading) -> serde_json::Value {
    let check = check_lights(
        &reading.label,
        reading.fullscreen,
        &reading.buttons,
        HEADER_CENTRE_Y,
        CENTRE_TOLERANCE,
    );
    serde_json::json!({
        "ok": true,
        "platform": "macos",
        "coordinates": "buttons: window-content points, origin top-left (y down, as CSS px); window_frame: screen points, AppKit origin bottom-left",
        "label": reading.label,
        "fullscreen": reading.fullscreen,
        "window_frame": reading.window_frame,
        "content_size": { "w": reading.content_size.0, "h": reading.content_size.1 },
        "title_bar_height": reading.title_bar_height,
        "title_bar_container_height": reading.title_bar_container_height,
        "buttons": reading.buttons,
        "expected_close_x": LIGHT_X,
        "check": check,
    })
}

/// Read the three standard window buttons off `window`'s NSWindow. MUST run on the main thread
/// (AppKit); the driver gets there with `run_on_main_thread`.
#[cfg(target_os = "macos")]
pub fn measure(window: &tauri::WebviewWindow) -> Result<LightsReading, String> {
    let ptr = window
        .ns_window()
        .map_err(|e| format!("no NSWindow for '{}': {e}", window.label()))?;
    if ptr.is_null() {
        return Err(format!("no NSWindow for '{}' (null handle)", window.label()));
    }
    // SAFETY: `ns_window` is the live NSWindow of this Tauri window; the caller runs this on the
    // main thread, which AppKit requires. Everything here only reads.
    unsafe { read_lights(&*(ptr as *const objc2_app_kit::NSWindow), window.label()) }
}

#[cfg(target_os = "macos")]
fn frame_of(r: objc2_foundation::NSRect) -> Frame {
    Frame {
        x: r.origin.x,
        y: r.origin.y,
        w: r.size.width,
        h: r.size.height,
    }
}

#[cfg(target_os = "macos")]
unsafe fn read_lights(window: &objc2_app_kit::NSWindow, label: &str) -> Result<LightsReading, String> {
    use objc2_app_kit::{NSView, NSWindowButton, NSWindowStyleMask};
    let content = window
        .contentView()
        .ok_or_else(|| format!("window '{label}' has no content view"))?;
    let bounds = frame_of(content.bounds());
    let flipped = content.isFlipped();
    let mut buttons = Vec::with_capacity(3);
    let mut container_h = None;
    for (name, kind) in [
        ("close", NSWindowButton::CloseButton),
        ("miniaturize", NSWindowButton::MiniaturizeButton),
        ("zoom", NSWindowButton::ZoomButton),
    ] {
        match window.standardWindowButton(kind) {
            Some(button) => {
                let view: &NSView = &button;
                // Into the content view's coordinates (AppKit converts through the window, so a
                // button in the title-bar container next to the content view converts fine).
                let r = content.convertRect_fromView(view.bounds(), Some(view));
                if container_h.is_none() {
                    container_h = view
                        .superview()
                        .and_then(|tb| tb.superview())
                        .map(|c| NSView::frame(&c).size.height);
                }
                buttons.push(Button::new(
                    name,
                    Some(top_left(frame_of(r), bounds, flipped)),
                    // Hidden itself OR inside a hidden title bar / container: either way no light
                    // is drawn (review of B349 (a)).
                    view.isHiddenOrHasHiddenAncestor(),
                ));
            }
            None => buttons.push(Button::new(name, None, false)),
        }
    }
    let frame = frame_of(window.frame());
    Ok(LightsReading {
        label: label.to_string(),
        fullscreen: window.styleMask().contains(NSWindowStyleMask::FullScreen),
        window_frame: frame,
        content_size: (bounds.w, bounds.h),
        title_bar_height: frame.h - window.contentLayoutRect().size.height,
        title_bar_container_height: container_h,
        buttons,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lights_centre_on_the_header_line() {
        // A4: the lights at (16, 18) put their centre on y 24, the centre of the pane headers and
        // of the sidebar's first row.
        assert_eq!(app_light_position(), (16.0, 18.0));
        let (_, y) = app_light_position();
        assert_eq!(y + LIGHT_DIAMETER / 2.0, HEADER_CENTRE_Y);
    }

    #[test]
    fn the_position_follows_the_header_height() {
        // A 36 px bar (the old top bar) would centre them at 18 -> y 12; a 48 px row -> 18.
        assert_eq!(light_position(36.0 / 2.0, 12.0, 16.0), (16.0, 12.0));
        assert_eq!(light_position(48.0 / 2.0, 12.0, 16.0), (16.0, 18.0));
        // Never above the window's edge.
        assert_eq!(light_position(2.0, 12.0, 16.0).1, 0.0);
    }

    #[test]
    fn a_button_is_centred_on_the_header_line() {
        // B165: the measured AppKit button is 14 pt tall in a non-flipped title bar; in a 48 pt bar
        // its origin is 17, i.e. its centre 24 below the top.
        assert_eq!(button_origin_y(48.0, 24.0, 14.0, false), 17.0);
        assert_eq!(button_origin_y(48.0, 24.0, 14.0, true), 17.0);
        // a taller bar keeps the centre 24 from the TOP, not from the bottom
        assert_eq!(button_origin_y(60.0, 24.0, 14.0, false), 29.0);
    }

    #[test]
    fn the_settled_re_apply_waits_for_quiet() {
        assert!(!settled(1_000, 1_000 + SETTLE_MS - 1));
        assert!(settled(1_000, 1_000 + SETTLE_MS));
        // a clock that went backwards waits rather than firing early (saturating)
        assert!(!settled(5_000, 4_000));
    }

    #[test]
    fn the_config_leaves_the_lights_to_this_module() {
        // B326: tao re-runs its `trafficLightPosition` inset on every draw of its view and shrinks the
        // title-bar container to `button + y`; with y 18 that is 32 pt, which put our buttons (placed
        // for a 48 pt bar) at centre ~8 after a background launch. The config must not set it.
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.macos.conf.json")).expect("valid json");
        let main = &conf["app"]["windows"][0];
        assert_eq!(main["label"].as_str(), Some("main"));
        assert_eq!(main["titleBarStyle"].as_str(), Some("Overlay"));
        assert!(
            main.get("trafficLightPosition").is_none(),
            "tauri.macos.conf.json must not set trafficLightPosition (tao's draw-time inset fights ours)"
        );
    }

    #[test]
    fn only_the_main_window_sets_its_title() {
        assert!(may_set_title("main"));
        assert!(!may_set_title("detached_alpha"));
        assert!(!may_set_title(""));
    }

    #[test]
    fn tao_s_inset_with_the_old_config_put_the_centre_near_the_top() {
        // The measured 7.8: a 14 pt button placed for a 48 pt bar (origin 17, non-flipped) inside a
        // container tao shrank to 14 + 18 = 32 pt sits 32 - 17 - 7 = 8 pt below the top.
        let bar_h = 2.0 * HEADER_CENTRE_Y;
        let origin = button_origin_y(bar_h, HEADER_CENTRE_Y, 14.0, false);
        let tao_container = 14.0 + app_light_position().1;
        assert_eq!(tao_container - origin - 7.0, 8.0);
    }

    // ---- B349 (a): the measured position ----

    /// The three buttons as `apply` leaves them: 14 pt tall, origin y 17 below the top, 20 pt apart.
    fn applied(centre: f64) -> Vec<Button> {
        ["close", "miniaturize", "zoom"]
            .iter()
            .enumerate()
            .map(|(i, n)| {
                let f = Frame {
                    x: LIGHT_X + 20.0 * i as f64,
                    y: centre - 7.0,
                    w: 14.0,
                    h: 14.0,
                };
                Button::new(n, Some(f), false)
            })
            .collect()
    }

    #[test]
    fn a_rect_in_a_non_flipped_view_is_measured_from_the_top() {
        // A 14 pt button whose bottom sits 769 pt above the bottom of an 800 pt content view: its
        // top is 800 - 783 = 17 below the top edge, its centre 24 - the header line.
        let bounds = Frame {
            x: 0.0,
            y: 0.0,
            w: 1200.0,
            h: 800.0,
        };
        let r = top_left(
            Frame {
                x: 16.0,
                y: 769.0,
                w: 14.0,
                h: 14.0,
            },
            bounds,
            false,
        );
        assert_eq!(
            r,
            Frame {
                x: 16.0,
                y: 17.0,
                w: 14.0,
                h: 14.0
            }
        );
        assert_eq!(r.centre_y(), HEADER_CENTRE_Y);
        // A flipped view already runs downward; a bounds origin is subtracted either way.
        assert_eq!(
            top_left(
                Frame {
                    x: 16.0,
                    y: 17.0,
                    w: 14.0,
                    h: 14.0
                },
                bounds,
                true
            )
            .y,
            17.0
        );
        let shifted = Frame {
            x: 4.0,
            y: 10.0,
            w: 1200.0,
            h: 800.0,
        };
        assert_eq!(
            top_left(
                Frame {
                    x: 20.0,
                    y: 27.0,
                    w: 14.0,
                    h: 14.0
                },
                shifted,
                true
            ),
            Frame {
                x: 16.0,
                y: 17.0,
                w: 14.0,
                h: 14.0
            }
        );
        assert_eq!(
            top_left(
                Frame {
                    x: 20.0,
                    y: 779.0,
                    w: 14.0,
                    h: 14.0
                },
                shifted,
                false
            )
            .y,
            17.0
        );
    }

    #[test]
    fn the_lights_apply_places_pass_the_check() {
        let v = check_lights(
            "main",
            false,
            &applied(HEADER_CENTRE_Y),
            HEADER_CENTRE_Y,
            CENTRE_TOLERANCE,
        );
        assert_eq!(v.verdict, "pass", "{:?}", v.problems);
        assert!(v.problems.is_empty());
        // The tolerance edge: half a point passes, more fails.
        assert_eq!(
            check_lights("main", false, &applied(24.5), HEADER_CENTRE_Y, CENTRE_TOLERANCE).verdict,
            "pass"
        );
        assert_eq!(
            check_lights("main", false, &applied(24.51), HEADER_CENTRE_Y, CENTRE_TOLERANCE).verdict,
            "fail"
        );
    }

    #[test]
    fn the_positions_of_the_old_bugs_fail_and_name_the_button() {
        // B165: AppKit's default centre ~15.8; B326: tao's shrunk container left them at ~7.8.
        for centre in [15.8, 7.8] {
            let v = check_lights("main", false, &applied(centre), HEADER_CENTRE_Y, CENTRE_TOLERANCE);
            assert_eq!(v.verdict, "fail");
            assert_eq!(v.problems.len(), 3, "{:?}", v.problems);
            assert!(v.problems[0].starts_with("close: centre y"), "{}", v.problems[0]);
            assert!(
                v.problems[0].contains(&format!("{centre:.2}")),
                "{}",
                v.problems[0]
            );
        }
    }

    #[test]
    fn a_missing_hidden_or_reordered_button_fails() {
        let mut b = applied(HEADER_CENTRE_Y);
        b[2] = Button::new("zoom", None, false);
        let v = check_lights("main", false, &b, HEADER_CENTRE_Y, CENTRE_TOLERANCE);
        assert_eq!(v.verdict, "fail");
        assert_eq!(
            v.problems,
            vec!["zoom: the window has no such button".to_string()]
        );

        let mut b = applied(HEADER_CENTRE_Y);
        b[0].hidden = true;
        assert_eq!(
            check_lights("main", false, &b, HEADER_CENTRE_Y, CENTRE_TOLERANCE).problems,
            vec!["close: hidden".to_string()]
        );

        let mut b = applied(HEADER_CENTRE_Y);
        b.swap(0, 2);
        let (n0, n2) = (b[0].name, b[2].name);
        b[0].name = n2;
        b[2].name = n0;
        let v = check_lights("main", false, &b, HEADER_CENTRE_Y, CENTRE_TOLERANCE);
        assert_eq!(v.verdict, "fail");
        assert!(v.problems[0].starts_with("order:"), "{:?}", v.problems);

        let v = check_lights("main", false, &[], HEADER_CENTRE_Y, CENTRE_TOLERANCE);
        assert_eq!(v.problems.len(), 3);
    }

    #[test]
    fn full_screen_and_other_windows_are_skipped_never_passed() {
        // Even lights at the wrong height are not judged where the app does not place them.
        let wrong = applied(7.8);
        let fs = check_lights("main", true, &wrong, HEADER_CENTRE_Y, CENTRE_TOLERANCE);
        assert_eq!(fs.verdict, "skipped");
        assert!(fs
            .skipped_because
            .as_deref()
            .unwrap_or("")
            .contains("full screen"));
        let other = check_lights(
            "detached_alpha_abc12345",
            false,
            &wrong,
            HEADER_CENTRE_Y,
            CENTRE_TOLERANCE,
        );
        assert_eq!(other.verdict, "skipped");
        assert!(other.problems.is_empty());
    }

    #[test]
    fn the_verb_payload_carries_the_reading_and_the_check() {
        let reading = LightsReading {
            label: "main".into(),
            fullscreen: false,
            window_frame: Frame {
                x: 100.0,
                y: 200.0,
                w: 1200.0,
                h: 800.0,
            },
            content_size: (1200.0, 800.0),
            title_bar_height: 28.0,
            title_bar_container_height: Some(48.0),
            buttons: applied(HEADER_CENTRE_Y),
        };
        let v = lights_payload(&reading);
        assert_eq!(v["ok"], true);
        assert_eq!(v["platform"], "macos");
        assert_eq!(v["fullscreen"], false);
        assert_eq!(v["window_frame"]["w"], 1200.0);
        assert_eq!(v["content_size"]["h"], 800.0);
        assert_eq!(v["title_bar_container_height"], 48.0);
        assert_eq!(v["buttons"][0]["name"], "close");
        assert_eq!(v["buttons"][0]["frame"]["x"], LIGHT_X);
        assert_eq!(v["buttons"][0]["centre_y"], HEADER_CENTRE_Y);
        assert_eq!(v["check"]["verdict"], "pass");
        assert_eq!(v["check"]["expected_centre_y"], HEADER_CENTRE_Y);
        assert!(v["check"].get("skipped_because").is_none());
    }
}
