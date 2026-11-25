//! B607 (report 2026-11-24-1107, his pick: variant A, the thumbnail strip): a report carries
//! several screenshots. The dialog numbers its shots (0 = the window capture taken when it opened);
//! each one's bytes cross the IPC bridge once and wait here, by that id, until Save writes the
//! ones still in the dialog's list, in its order. One dialog at a time, so one list is enough.

use std::sync::Mutex;

/// More than this many held shots: the oldest extra one is dropped (the dialog says the limit).
pub(crate) const MAX_SHOTS: usize = 12;

#[derive(Clone)]
pub(crate) struct Shot {
    pub id: u32,
    pub bytes: Vec<u8>,
    /// The file extension it is saved under (`report::image_ext`).
    pub ext: &'static str,
}

static SHOTS: Mutex<Vec<Shot>> = Mutex::new(Vec::new());

fn with<T>(f: impl FnOnce(&mut Vec<Shot>) -> T) -> Result<T, String> {
    let mut g = SHOTS.lock().map_err(|e| e.to_string())?;
    Ok(f(&mut g))
}

/// A new dialog: nothing held.
pub(crate) fn clear() -> Result<(), String> {
    with(|v| v.clear())
}

/// Hold `bytes` as shot `id` (replacing one with the same id).
pub(crate) fn put(id: u32, bytes: Vec<u8>, ext: &'static str) -> Result<(), String> {
    with(|v| {
        if let Some(s) = v.iter_mut().find(|s| s.id == id) {
            s.bytes = bytes;
            s.ext = ext;
            return;
        }
        if v.len() >= MAX_SHOTS {
            if let Some(i) = v.iter().position(|s| s.id != 0) {
                v.remove(i);
            }
        }
        v.push(Shot { id, bytes, ext });
    })
}

pub(crate) fn drop_shot(id: u32) -> Result<(), String> {
    with(|v| v.retain(|s| s.id != id))
}

/// The held shots named by `ids`, in that order (an id not held is skipped).
pub(crate) fn ordered(ids: &[u32]) -> Result<Vec<Shot>, String> {
    with(|v| {
        ids.iter()
            .filter_map(|id| v.iter().find(|s| s.id == *id).cloned())
            .collect()
    })
}

/// B607: the dialog removed one of its shots.
#[tauri::command]
pub(crate) async fn report_drop_shot(id: u32) -> Result<(), String> {
    drop_shot(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// E8: the shots the dialog still lists come back in its order; a removed one does not.
    /// (One test touches the shared list: tests run in parallel.)
    #[test]
    fn e8_shots_are_held_by_id_and_given_back_in_the_dialogs_order() {
        clear().unwrap();
        put(0, vec![0], "png").unwrap();
        put(1, vec![1], "jpg").unwrap();
        put(2, vec![2], "png").unwrap();
        drop_shot(1).unwrap();
        let got: Vec<(u32, &str)> = ordered(&[2, 1, 0])
            .unwrap()
            .iter()
            .map(|s| (s.id, s.ext))
            .collect();
        assert_eq!(got, vec![(2, "png"), (0, "png")]);
        // the same id replaces (the window capture put back)
        put(0, vec![9], "png").unwrap();
        assert_eq!(ordered(&[0]).unwrap()[0].bytes, vec![9]);
        // the cap keeps the window capture and drops the oldest extra
        for id in 10..10 + MAX_SHOTS as u32 {
            put(id, vec![], "png").unwrap();
        }
        let held = with(|v| v.iter().map(|s| s.id).collect::<Vec<_>>()).unwrap();
        assert_eq!(held.len(), MAX_SHOTS);
        assert!(held.contains(&0) && !held.contains(&2));
        clear().unwrap();
    }
}
