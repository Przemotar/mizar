//! The one running rebuild: its status, the reporter that streams it to the UI, and the guard that lets a second request attach.
//! B83: split out of `rebuild.rs`; every item is re-exported from `crate::rebuild`.

use super::*;

/// One rebuild at a time. A second one would have two `cargo` processes fighting over the same
/// `target/` lock and two swaps racing for the same install slot.
pub(super) static REBUILD_RUNNING: AtomicBool = AtomicBool::new(false);

/// T1836 (owner s849): what the rebuild is doing, kept HERE rather than in the panel. The panel is
/// a view that the operator closes and reopens mid-build; it used to own the only copy of the
/// progress, so a reopened panel knew nothing and a second click hit the one-at-a-time lock as
/// "Build failed". Now a reopened panel reads this and re-attaches to the build that is running.
pub(super) static REBUILD_STATE: Mutex<RebuildStatus> = Mutex::new(RebuildStatus::EMPTY);

/// How many transcript lines the status keeps (the panel's own tail is the same size).
pub(crate) const STATUS_TAIL_LINES: usize = 200;

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RebuildStatus {
    pub running: bool,
    /// The step the build is on (`pnpm tauri build --no-bundle`), empty before the first one.
    pub step: String,
    /// Epoch seconds the build was claimed; 0 = no build since the app started.
    pub started_at: u64,
    pub source_dir: String,
    /// `<branch>@<short-sha>` the build is building (the commit), empty until it is known.
    pub git_ref: String,
    pub log_path: String,
    pub tail: Vec<String>,
    /// Set once a build finished well: what the panel needs to offer the restart.
    pub outcome: Option<RebuildOutcome>,
    /// Set once a build failed: the reason. Never set while running.
    pub error: Option<String>,
}

impl RebuildStatus {
    pub(super) const EMPTY: RebuildStatus = RebuildStatus {
        running: false,
        step: String::new(),
        started_at: 0,
        source_dir: String::new(),
        git_ref: String::new(),
        log_path: String::new(),
        tail: Vec::new(),
        outcome: None,
        error: None,
    };

    fn push(&mut self, line: String) {
        self.tail.push(line);
        let over = self.tail.len().saturating_sub(STATUS_TAIL_LINES);
        if over > 0 {
            self.tail.drain(..over);
        }
    }

    /// Fold one progress event into the status. The lines mirror what the panel prints for the
    /// same event, so a re-attached panel shows the transcript the original one was showing.
    pub(crate) fn apply(&mut self, ev: &RebuildEvent) {
        match ev {
            RebuildEvent::Started {
                source_dir,
                git_ref,
                log_path,
            } => {
                self.source_dir = source_dir.clone();
                self.git_ref = git_ref.clone();
                self.log_path = log_path.clone();
                self.push(format!("building {source_dir} @ {git_ref}"));
            }
            RebuildEvent::Step { name } => {
                self.step = name.clone();
                self.push(format!("$ {name}"));
            }
            RebuildEvent::Line { text } => self.push(text.clone()),
            RebuildEvent::Finished { ok, artifact, error } => {
                self.running = false;
                if *ok {
                    self.outcome = artifact.as_ref().map(|a| RebuildOutcome {
                        artifact: a.clone(),
                        log_path: self.log_path.clone(),
                        git_ref: self.git_ref.clone(),
                    });
                } else {
                    self.error = Some(error.clone().unwrap_or_else(|| "the build failed".into()));
                }
            }
        }
    }
}

/// The progress sink every build step writes to: it folds the event into the shared status and
/// forwards it to the panel that started the build (which may have been closed since; the send
/// then goes nowhere, and the status still has it).
#[derive(Clone)]
pub(crate) struct Reporter {
    pub(super) chan: Channel<RebuildEvent>,
    pub(super) state: &'static Mutex<RebuildStatus>,
}

impl Reporter {
    pub(crate) fn send(&self, ev: RebuildEvent) -> tauri::Result<()> {
        if let Ok(mut s) = self.state.lock() {
            s.apply(&ev);
        }
        self.chan.send(ev)
    }
}

pub(crate) struct RunningGuard {
    slot: &'static AtomicBool,
    state: &'static Mutex<RebuildStatus>,
}

impl Drop for RunningGuard {
    fn drop(&mut self) {
        // A build that ends without a `Finished` (a panic) must not read as running forever.
        if let Ok(mut s) = self.state.lock() {
            if s.running {
                s.running = false;
                s.error = Some("the rebuild stopped without reporting a result".into());
            }
        }
        self.slot.store(false, Ordering::SeqCst);
    }
}

/// Claim the single rebuild slot, or get the status of the build that holds it. A guard, not a
/// bare flag, so an early return or a panic in the build cannot leave the slot claimed forever (the
/// failure mode that turns a one-at-a-time guard into a never-again guard). T1836: a second request
/// is not an error - it is "one is running, here it is", which the panel attaches to.
#[allow(clippy::result_large_err)]
pub(crate) fn claim_or_attach(
    slot: &'static AtomicBool,
    state: &'static Mutex<RebuildStatus>,
    now: u64,
) -> Result<RunningGuard, RebuildStatus> {
    // (the large Err is the point: it IS the running build's status the panel attaches to - boxing
    // it would add an allocation to a once-per-rebuild call; see the allow on the fn)
    if slot
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(state.lock().map(|s| s.clone()).unwrap_or(RebuildStatus {
            running: true,
            ..RebuildStatus::EMPTY
        }));
    }
    if let Ok(mut s) = state.lock() {
        *s = RebuildStatus {
            running: true,
            started_at: now,
            ..RebuildStatus::EMPTY
        };
    }
    Ok(RunningGuard { slot, state })
}

/// T1836: the panel polls this on open. Answers from memory; never touches the build.
#[tauri::command(async)]
pub(crate) fn rebuild_status() -> RebuildStatus {
    REBUILD_STATE
        .lock()
        .map(|s| s.clone())
        .unwrap_or(RebuildStatus::EMPTY)
}

/// What `rebuild_launcher` answers: the finished build, or (T1836) the build already running.
#[derive(Clone, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum RebuildReply {
    Built(RebuildOutcome),
    AlreadyRunning(RebuildStatus),
}

#[derive(Clone, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum RebuildEvent {
    Started {
        source_dir: String,
        git_ref: String,
        log_path: String,
    },
    Step {
        name: String,
    },
    Line {
        text: String,
    },
    Finished {
        ok: bool,
        artifact: Option<String>,
        error: Option<String>,
    },
}
