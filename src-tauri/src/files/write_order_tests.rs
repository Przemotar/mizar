// B407 review: two saves of one file that finish out of order must leave the NEWER one.
use super::write_in_order;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

#[test]
fn an_older_save_that_lands_after_a_newer_one_is_dropped() {
    let map = Mutex::new(BTreeMap::new());
    let key = PathBuf::from("/mock/project/settings.json");
    let mut disk: Vec<&str> = Vec::new();
    write_in_order(&map, key.clone(), 2, || {
        disk.push("second");
        Ok(())
    })
    .unwrap();
    write_in_order(&map, key.clone(), 1, || {
        disk.push("first");
        Ok(())
    })
    .unwrap();
    write_in_order(&map, key, 3, || {
        disk.push("third");
        Ok(())
    })
    .unwrap();
    assert_eq!(disk, ["second", "third"]);
}

#[test]
fn another_path_and_a_failed_write_do_not_block_a_save() {
    let map = Mutex::new(BTreeMap::new());
    let a = PathBuf::from("/mock/project/a.txt");
    let b = PathBuf::from("/mock/project/b.txt");
    write_in_order(&map, a.clone(), 5, || Ok(())).unwrap();
    let mut wrote_b = false;
    write_in_order(&map, b.clone(), 4, || {
        wrote_b = true;
        Ok(())
    })
    .unwrap();
    assert!(wrote_b, "a ticket on another path never drops this one");
    assert!(write_in_order(&map, b.clone(), 6, || Err("disk full".into())).is_err());
    let mut retried = false;
    write_in_order(&map, b, 5, || {
        retried = true;
        Ok(())
    })
    .unwrap();
    assert!(retried, "a failed write records no ticket");
}
