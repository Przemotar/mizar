//! The per-session event store, poison-tolerant, capped per session.
//! B83: split out of `observability.rs`; every item is re-exported from `crate::observability`.

use super::*;

pub type SessionId = String;

/// Tauri-managed state: per-session ring of observability events, capped per session (default
/// 1000) so long lists stay cheap.
#[derive(Default)]
pub struct ObservabilityState {
    /// Per-session event log. A sync Mutex: ingestion is a fast write, queries are occasional.
    pub(super) events: Mutex<HashMap<SessionId, Vec<ObservabilityEvent>>>,
    /// Per-session current conversation turn (1-indexed), bumped on a stream-json `result`.
    /// Absent = turn 1.
    pub(super) turns: Mutex<HashMap<SessionId, u32>>,
}

/// Default cap per session — older events dropped FIFO.
pub(super) const DEFAULT_MAX_EVENTS_PER_SESSION: usize = 1000;

/// Poison-tolerant lock: observability is non-critical telemetry, so one panic must not cascade
/// into every later append/query. Worst case is a slightly inconsistent map.
pub(super) fn lock_or_recover<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl ObservabilityState {
    /// Cap enforcement: drop the oldest when over MAX. s811: turn-0 ContextPreload is EXEMPT - it
    /// sits at the front, and a plain front-drain would delete what the session was born with.
    fn enforce_cap(entry: &mut Vec<ObservabilityEvent>) {
        if entry.len() > DEFAULT_MAX_EVENTS_PER_SESSION {
            let mut drop_count = entry.len() - DEFAULT_MAX_EVENTS_PER_SESSION;
            entry.retain(|e| {
                if drop_count == 0 {
                    return true;
                }
                if matches!(e, ObservabilityEvent::ContextPreload { .. }) {
                    return true;
                }
                drop_count -= 1;
                false
            });
        }
    }

    /// Append an event to the per-session log (FIFO cap).
    ///
    /// T1745 (s832): IDEMPOTENT, and the ONLY ingestion path. Returns `false` when an event with the
    /// same `ObservabilityEvent::identity()` is already logged, so the caller skips the emit too
    /// (the producer-side fix for duplicated rows; see `identity()`).
    pub fn append(&self, event: ObservabilityEvent) -> bool {
        let session_id = event.session_id().to_string();
        let identity = event.identity();
        let mut guard = lock_or_recover(&self.events);
        let entry = guard.entry(session_id).or_default();
        if entry.iter().any(|e| e.identity() == identity) {
            return false;
        }
        entry.push(event);
        Self::enforce_cap(entry);
        true
    }

    /// Get the events for a specific session, sorted by timestamp ascending.
    pub fn get(&self, session_id: &str) -> Vec<ObservabilityEvent> {
        let guard = lock_or_recover(&self.events);
        let mut events = guard.get(session_id).cloned().unwrap_or_default();
        events.sort_by_key(|e| e.timestamp());
        events
    }

    /// Get all events flat (cross-session), sorted by timestamp ascending.
    pub fn get_all(&self) -> Vec<ObservabilityEvent> {
        let guard = lock_or_recover(&self.events);
        let mut events: Vec<ObservabilityEvent> = guard.values().flat_map(|v| v.iter().cloned()).collect();
        events.sort_by_key(|e| e.timestamp());
        events
    }

    /// Clear the events for a session (e.g. the session closed). Resets the turn counter too.
    pub fn clear_session(&self, session_id: &str) {
        let mut guard = lock_or_recover(&self.events);
        guard.remove(session_id);
        let mut turns = lock_or_recover(&self.turns);
        turns.remove(session_id);
    }

    /// Current conversation turn for a session (1-indexed; 1 before the first `result` event).
    pub fn current_turn(&self, session_id: &str) -> u32 {
        let turns = lock_or_recover(&self.turns);
        *turns.get(session_id).unwrap_or(&1)
    }

    /// Advance the turn (on a stream-json `result` line). Saturating.
    pub fn bump_turn(&self, session_id: &str) {
        let mut turns = lock_or_recover(&self.turns);
        let entry = turns.entry(session_id.to_string()).or_insert(1);
        *entry = entry.saturating_add(1);
    }

    /// Set the turn explicitly (transcript backfill: a resumed session continues at N+1). Floors at 1.
    pub fn set_turn(&self, session_id: &str, turn: u32) {
        let mut turns = lock_or_recover(&self.turns);
        turns.insert(session_id.to_string(), turn.max(1));
    }
}

/// Helper: the current timestamp in Unix epoch ms.
pub fn now_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
