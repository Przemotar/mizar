/// B901: the editor's text began as `expected`; is that still what the file holds? A file Claude
/// changed (or deleted) meanwhile is not written over in silence.
pub(crate) const CHANGED_ON_DISK: &str = "changed-on-disk";

pub(super) fn check(target: &std::path::Path, expected: Option<&str>) -> Result<(), String> {
    match expected {
        Some(text) if std::fs::read(target).ok().as_deref() != Some(text.as_bytes()) => {
            Err(CHANGED_ON_DISK.into())
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::{check, CHANGED_ON_DISK};

    // B901: the editor's save is refused when the file holds anything but the text the editor began with.
    #[test]
    fn b901_a_file_changed_meanwhile_is_not_written_over() {
        let file = std::env::temp_dir().join(format!("lc-b901-{}", uuid::Uuid::new_v4()));
        std::fs::write(&file, "one\r\n").unwrap();
        assert_eq!(check(&file, Some("one\r\n")), Ok(()));
        assert_eq!(check(&file, Some("one\n")), Err(CHANGED_ON_DISK.to_string()));
        assert_eq!(check(&file, None), Ok(()));
        std::fs::remove_file(&file).unwrap();
        assert_eq!(check(&file, Some("one\r\n")), Err(CHANGED_ON_DISK.to_string()));
    }
}
