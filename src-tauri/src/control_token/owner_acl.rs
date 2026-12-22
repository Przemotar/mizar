//! B478 (c): "only this user can read it" on Windows, where there is no mode bit. A file there takes
//! the ACL of its folder, and `icacls` showed another local group with read access to the token
//! files. These calls give a file, or the session-host folder, a protected DACL naming this user and
//! SYSTEM (`host_protocol::owner_file_sddl`, the same approach as the pipe's). Unix keeps its modes:
//! `restrict_file` and `restrict_folder` do nothing there.
//!
//! A NEW SECRET IS BORN CLOSED. Windows checks access when a file is opened, so a handle taken under
//! the inherited ACL outlives any DACL set afterwards and can read what comes later.
//! [`create_new_private`] creates the file with its descriptor in the same call, leaving no such gap.
//!
//! NEVER IN THE WAY. A DACL that cannot be set is logged and the app goes on with the file as it was.
//! A DACL that leaves this process unable to open the path is taken back, so the app cannot lock
//! itself out of its own file. A path that already holds exactly the wanted DACL is left alone: a
//! repeat costs one read, and setting a folder's DACL walks everything inside it. A set that fails
//! puts the old DACL back, so a folder that stopped partway does not pass for done and the next call
//! tries again.
//!
//! THE FOLDER MATTERS LESS THAN THE FILES. Windows lets anyone traverse a folder they cannot list,
//! so a folder's DACL guards what is in it only through what its children inherit: Windows passes the
//! new DACL down to what is there when it is set, and new files inherit it. A secret still gets its
//! own [`restrict_file`], which holds even if the folder's call failed.

#[cfg(windows)]
pub use win::{create_new_private, restrict_file, restrict_folder};

/// Nothing to do: Unix files are created with their mode.
#[cfg(not(windows))]
pub fn restrict_file(_path: &std::path::Path) {}

/// Nothing to do: Unix files are created with their mode.
#[cfg(not(windows))]
pub fn restrict_folder(_path: &std::path::Path) {}

#[cfg(all(test, windows))]
pub(crate) use win::is_owner_only;

#[cfg(windows)]
mod win {
    use crate::host_protocol::{owner_file_sddl, owner_folder_sddl};
    use std::fs::File;
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::FromRawHandle;
    use std::path::Path;
    use windows_sys::Win32::Foundation::{LocalFree, ERROR_SUCCESS, GENERIC_WRITE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, GetNamedSecurityInfoW,
        SetNamedSecurityInfoW, SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use windows_sys::Win32::Security::{
        GetAce, GetSecurityDescriptorControl, GetSecurityDescriptorDacl, ACE_HEADER, ACL,
        DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
        SECURITY_ATTRIBUTES, SE_DACL_PROTECTED, UNPROTECTED_DACL_SECURITY_INFORMATION,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };

    /// Create `path`, which must not exist, already owner-only. Refuses a file or link that is there,
    /// like `create_new`. If the descriptor cannot be used the file is still created, the old way
    /// (logged): the app needs the file more than the hardening.
    pub fn create_new_private(path: &Path) -> io::Result<File> {
        create_or_fall_back(path, owner_sddl(owner_file_sddl))
    }

    fn create_or_fall_back(path: &Path, sddl: io::Result<String>) -> io::Result<File> {
        match sddl.and_then(|s| create_under(path, &s, |p| File::open(p).is_ok())) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Err(e),
            Err(e) => {
                log::warn!("owner_acl: {} was not created owner-only: {e}", path.display());
                let file = std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(path)?;
                restrict_file(path);
                Ok(file)
            }
            ok => ok,
        }
    }

    /// `CreateFileW` with `sddl` as the new file's descriptor. A file this process then cannot open
    /// goes back to its folder's ACL: it is still empty, so nothing is exposed.
    fn create_under(path: &Path, sddl: &str, usable: impl Fn(&Path) -> bool) -> io::Result<File> {
        let wanted = parse_sddl(sddl)?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: wanted.0,
            bInheritHandle: 0,
        };
        let name = wide(path);
        let handle = unsafe {
            CreateFileW(
                name.as_ptr(),
                GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                &attributes,
                CREATE_NEW,
                FILE_ATTRIBUTE_NORMAL,
                std::ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let file = unsafe { File::from_raw_handle(handle) };
        if !usable(path) {
            let inherit = parse_sddl("D:")?;
            let undone = set_dacl(path, dacl_of(&inherit)?, false);
            log::warn!(
                "owner_acl: this process could not open {} under its new ACL, so it takes its folder's \
                 ({undone:?})",
                path.display()
            );
        }
        Ok(file)
    }

    /// Give `path` the owner-only DACL for a file. Failure is logged, never returned.
    pub fn restrict_file(path: &Path) {
        restrict(path, owner_file_sddl, |p| std::fs::File::open(p).is_ok());
    }

    /// Give `path` the owner-only DACL for a folder, inherited by what it holds and what comes later.
    /// Failure is logged, never returned.
    pub fn restrict_folder(path: &Path) {
        restrict(path, owner_folder_sddl, |p| std::fs::read_dir(p).is_ok());
    }

    fn restrict(path: &Path, sddl_for: fn(&str) -> Option<String>, usable: impl Fn(&Path) -> bool) {
        let result = owner_sddl(sddl_for).and_then(|sddl| apply(path, &sddl, usable));
        if let Err(e) = result {
            log::warn!("owner_acl: {} keeps the ACL it had: {e}", path.display());
        }
    }

    fn owner_sddl(sddl_for: fn(&str) -> Option<String>) -> io::Result<String> {
        let sid = own_sid()?;
        sddl_for(&sid).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, format!("not a SID: {sid}")))
    }

    fn apply(path: &Path, sddl: &str, usable: impl Fn(&Path) -> bool) -> io::Result<()> {
        apply_with(path, sddl, usable, |p, dacl| set_dacl(p, dacl, true))
    }

    /// Set `sddl` on `path` with `set` unless `path` holds exactly that DACL. `protected` alone says
    /// nothing about who is in it. If `set` fails, or `usable` does after it, the old DACL goes back.
    fn apply_with(
        path: &Path,
        sddl: &str,
        usable: impl Fn(&Path) -> bool,
        set: impl Fn(&Path, *const ACL) -> io::Result<()>,
    ) -> io::Result<()> {
        let before = Current::read(path)?;
        let wanted = parse_sddl(sddl)?;
        let dacl = dacl_of(&wanted)?;
        if before.protected && aces(before.dacl)? == aces(dacl)? {
            return Ok(());
        }
        if let Err(e) = set(path, dacl) {
            let undone = set_dacl(path, before.dacl, before.protected);
            return Err(io::Error::other(format!(
                "{e}; the ACL it had was put back, so the next call tries again ({undone:?})"
            )));
        }
        if usable(path) {
            return Ok(());
        }
        let undone = set_dacl(path, before.dacl, before.protected);
        Err(io::Error::other(format!(
            "this process could not open it under the new ACL, so it was taken back ({undone:?})"
        )))
    }

    /// Every ACE of a DACL as its bytes (type, flags, rights, SID), sorted, so two DACLs compare
    /// without caring how Windows ordered them. A null DACL has none.
    fn aces(dacl: *const ACL) -> io::Result<Vec<Vec<u8>>> {
        if dacl.is_null() {
            return Ok(Vec::new());
        }
        let count = unsafe { (*dacl).AceCount };
        let mut out = Vec::with_capacity(count as usize);
        for i in 0..count {
            let mut ace: *mut core::ffi::c_void = std::ptr::null_mut();
            if unsafe { GetAce(dacl, i as u32, &mut ace) } == 0 {
                return Err(io::Error::last_os_error());
            }
            out.push(unsafe {
                let size = (*(ace as *const ACE_HEADER)).AceSize as usize;
                std::slice::from_raw_parts(ace as *const u8, size).to_vec()
            });
        }
        out.sort();
        Ok(out)
    }

    /// A security descriptor the system allocated with `LocalAlloc`.
    struct Descriptor(PSECURITY_DESCRIPTOR);

    impl Drop for Descriptor {
        fn drop(&mut self) {
            unsafe { LocalFree(self.0) };
        }
    }

    /// The DACL a path has now. `dacl` points into `_descriptor`.
    struct Current {
        _descriptor: Descriptor,
        dacl: *mut ACL,
        protected: bool,
    }

    impl Current {
        fn read(path: &Path) -> io::Result<Self> {
            let name = wide(path);
            let mut dacl: *mut ACL = std::ptr::null_mut();
            let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            let rc = unsafe {
                GetNamedSecurityInfoW(
                    name.as_ptr(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut dacl,
                    std::ptr::null_mut(),
                    &mut sd,
                )
            };
            if rc != ERROR_SUCCESS {
                return Err(io::Error::from_raw_os_error(rc as i32));
            }
            let descriptor = Descriptor(sd);
            let (mut control, mut revision) = (0u16, 0u32);
            if unsafe { GetSecurityDescriptorControl(descriptor.0, &mut control, &mut revision) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Current {
                _descriptor: descriptor,
                dacl,
                protected: control & SE_DACL_PROTECTED != 0,
            })
        }
    }

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    fn parse_sddl(sddl: &str) -> io::Result<Descriptor> {
        let text: Vec<u16> = sddl.encode_utf16().chain(Some(0)).collect();
        let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                text.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Descriptor(sd))
    }

    fn dacl_of(sd: &Descriptor) -> io::Result<*mut ACL> {
        let (mut present, mut defaulted) = (0, 0);
        let mut dacl: *mut ACL = std::ptr::null_mut();
        if unsafe { GetSecurityDescriptorDacl(sd.0, &mut present, &mut dacl, &mut defaulted) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if present == 0 || dacl.is_null() {
            return Err(io::Error::other("the descriptor holds no DACL"));
        }
        Ok(dacl)
    }

    /// `protected` cuts the path off from its parent's ACEs; the other way restores them.
    fn set_dacl(path: &Path, dacl: *const ACL, protected: bool) -> io::Result<()> {
        let inheritance = if protected {
            PROTECTED_DACL_SECURITY_INFORMATION
        } else {
            UNPROTECTED_DACL_SECURITY_INFORMATION
        };
        let name = wide(path);
        let rc = unsafe {
            SetNamedSecurityInfoW(
                name.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | inheritance,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                dacl,
                std::ptr::null(),
            )
        };
        if rc != ERROR_SUCCESS {
            return Err(io::Error::from_raw_os_error(rc as i32));
        }
        Ok(())
    }

    /// This process's user SID as a string (`S-1-5-21-...`).
    fn own_sid() -> io::Result<String> {
        let sid = crate::host_client::own_user_sid()
            .ok_or_else(|| io::Error::other("this process's user SID could not be read"))?;
        let mut text: *mut u16 = std::ptr::null_mut();
        if unsafe { ConvertSidToStringSidW(sid.as_ptr() as *mut _, &mut text) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let owned = unsafe {
            let len = (0..).take_while(|&i| *text.add(i) != 0).count();
            let s = String::from_utf16_lossy(std::slice::from_raw_parts(text, len));
            LocalFree(text.cast());
            s
        };
        Ok(owned)
    }

    /// Protected, holding exactly the file's or the folder's owner-only DACL.
    #[cfg(test)]
    pub(crate) fn is_owner_only(path: &Path) -> bool {
        let now = Current::read(path).unwrap();
        let held = aces(now.dacl).unwrap();
        now.protected
            && [owner_file_sddl as fn(&str) -> Option<String>, owner_folder_sddl]
                .iter()
                .any(|sddl_for| {
                    let wanted = parse_sddl(&owner_sddl(*sddl_for).unwrap()).unwrap();
                    aces(dacl_of(&wanted).unwrap()).unwrap() == held
                })
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::path::PathBuf;
        use windows_sys::Win32::Security::Authorization::ConvertSecurityDescriptorToStringSecurityDescriptorW;

        fn scratch() -> PathBuf {
            let dir = std::env::temp_dir().join(format!("lc-owner-acl-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            dir
        }

        fn sddl_of(path: &Path) -> String {
            text_of(&Current::read(path).unwrap()._descriptor)
        }

        /// This user as Windows writes them in SDDL: the SID, or an alias ("LA" for the built-in
        /// administrator, whom GitHub's runners use).
        fn own_trustee() -> String {
            let one = text_of(&parse_sddl(&format!("D:(A;;FA;;;{})", own_sid().unwrap())).unwrap());
            format!(";;;{}", one.rsplit(";;;").next().unwrap())
        }

        fn text_of(sd: &Descriptor) -> String {
            let mut text: *mut u16 = std::ptr::null_mut();
            let mut len = 0u32;
            let ok = unsafe {
                ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    sd.0,
                    SDDL_REVISION_1,
                    DACL_SECURITY_INFORMATION,
                    &mut text,
                    &mut len,
                )
            };
            assert_ne!(ok, 0);
            let s = unsafe {
                let n = (0..).take_while(|&i| *text.add(i) != 0).count();
                let s = String::from_utf16_lossy(std::slice::from_raw_parts(text, n));
                LocalFree(text.cast());
                s
            };
            s
        }

        #[test]
        fn a_file_ends_up_with_this_user_and_system_and_nobody_else() {
            let dir = scratch();
            let file = dir.join("secret");
            std::fs::write(&file, "held").unwrap();
            assert!(!Current::read(&file).unwrap().protected, "a new file inherits");
            restrict_file(&file);
            let sddl = sddl_of(&file);
            assert!(sddl.starts_with("D:P"), "{sddl}");
            assert_eq!(sddl.matches("(A;").count(), 2, "{sddl}");
            assert!(sddl.contains(&own_trustee()), "{sddl}");
            assert!(sddl.contains(";SY)"), "{sddl}");
            let _ = std::fs::remove_dir_all(&dir);
        }

        /// The owner's rule: the app's own file stays the app's. Read, rewrite, delete, all still work.
        #[test]
        fn the_app_keeps_every_right_on_its_own_file() {
            let dir = scratch();
            let file = dir.join("secret");
            std::fs::write(&file, "held").unwrap();
            restrict_file(&file);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "held");
            std::fs::write(&file, "rewritten").unwrap();
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "rewritten");
            std::fs::remove_file(&file).unwrap();
            assert!(std::fs::remove_dir_all(&dir).is_ok());
        }

        #[test]
        fn a_folder_passes_it_on_to_what_it_holds_and_what_comes_later() {
            let dir = scratch();
            let home = dir.join("session-host");
            std::fs::create_dir_all(home.join("logs")).unwrap();
            let before = home.join("logs").join("old.log");
            std::fs::write(&before, "old").unwrap();
            restrict_folder(&home);
            assert!(is_owner_only(&home));
            let later = home.join("logs").join("new.log");
            std::fs::write(&later, "new").unwrap();
            for file in [&before, &later] {
                let sddl = sddl_of(file);
                assert_eq!(sddl.matches("(A;").count(), 2, "{sddl}");
                assert!(sddl.contains(&own_trustee()), "{sddl}");
            }
            assert_eq!(std::fs::read_to_string(&before).unwrap(), "old");
            assert!(std::fs::remove_dir_all(&dir).is_ok());
        }

        /// A file a running process holds open: the DACL does not depend on its share mode.
        #[test]
        fn a_folder_with_a_locked_file_in_it_still_gets_the_acl() {
            use std::os::windows::fs::OpenOptionsExt;
            let dir = scratch();
            let home = dir.join("session-host");
            std::fs::create_dir_all(&home).unwrap();
            let held = home.join("claude-session-host.exe");
            std::fs::write(&held, "exe").unwrap();
            let lock = std::fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(&held)
                .unwrap();
            restrict_folder(&home);
            assert!(is_owner_only(&home));
            assert_eq!(sddl_of(&held).matches("(A;").count(), 2);
            drop(lock);
            assert!(std::fs::remove_dir_all(&dir).is_ok());
        }

        #[test]
        fn a_dacl_that_locks_the_app_out_is_taken_back() {
            let dir = scratch();
            let file = dir.join("secret");
            std::fs::write(&file, "held").unwrap();
            let before = sddl_of(&file);
            let sddl = owner_file_sddl(&own_sid().unwrap()).unwrap();
            let e = apply(&file, &sddl, |_| false).unwrap_err();
            assert!(e.to_string().contains("taken back"), "{e}");
            // The same ACEs, inheriting again. Windows adds the `AI` marker when it recomputes
            // inheritance; it grants nothing.
            assert_eq!(sddl_of(&file).replacen("D:AI(", "D:(", 1), before);
            assert!(!Current::read(&file).unwrap().protected);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "held");
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn a_path_with_the_wanted_dacl_is_left_as_it_is() {
            let dir = scratch();
            let file = dir.join("secret");
            std::fs::write(&file, "held").unwrap();
            restrict_file(&file);
            let sddl = owner_file_sddl(&own_sid().unwrap()).unwrap();
            apply(&file, &sddl, |_| panic!("nothing was set, so nothing is checked")).unwrap();
            let folder = dir.join("session-host");
            std::fs::create_dir_all(&folder).unwrap();
            restrict_folder(&folder);
            let sddl = owner_folder_sddl(&own_sid().unwrap()).unwrap();
            apply(&folder, &sddl, |_| {
                panic!("nothing was set, so nothing is checked")
            })
            .unwrap();
            let _ = std::fs::remove_dir_all(&dir);
        }

        /// A protected DACL with a third party in it: the case the flag alone cannot see.
        fn make_protected_but_wider(path: &Path) {
            let sid = own_sid().unwrap();
            let wider = parse_sddl(&format!("D:P(A;;FA;;;{sid})(A;;FA;;;SY)(A;;FR;;;BU)")).unwrap();
            set_dacl(path, dacl_of(&wider).unwrap(), true).unwrap();
            assert!(Current::read(path).unwrap().protected);
            assert!(!is_owner_only(path));
        }

        #[test]
        fn a_protected_but_wider_dacl_is_corrected() {
            let dir = scratch();
            let file = dir.join("secret");
            std::fs::write(&file, "held").unwrap();
            make_protected_but_wider(&file);
            restrict_file(&file);
            assert!(is_owner_only(&file));
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "held");
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn a_lock_out_from_a_protected_dacl_goes_back_to_that_dacl() {
            let dir = scratch();
            let file = dir.join("secret");
            std::fs::write(&file, "held").unwrap();
            make_protected_but_wider(&file);
            let before = sddl_of(&file);
            let sddl = owner_file_sddl(&own_sid().unwrap()).unwrap();
            apply(&file, &sddl, |_| false).unwrap_err();
            assert_eq!(sddl_of(&file), before);
            let _ = std::fs::remove_dir_all(&dir);
        }

        /// A folder's set applies to the folder and stops on something inside it. Without the undo the
        /// folder would hold the wanted DACL and pass for done, with its children still wide.
        #[test]
        fn a_folder_set_that_stopped_partway_is_retried() {
            let dir = scratch();
            let home = dir.join("session-host");
            std::fs::create_dir_all(&home).unwrap();
            let sddl = owner_folder_sddl(&own_sid().unwrap()).unwrap();
            let partway = |p: &Path, dacl: *const ACL| {
                set_dacl(p, dacl, true).unwrap();
                Err(io::Error::other("stopped inside the folder"))
            };
            let e = apply_with(&home, &sddl, |_| true, partway).unwrap_err();
            assert!(e.to_string().contains("tries again"), "{e}");
            assert!(!is_owner_only(&home), "it does not pass for done");
            restrict_folder(&home);
            assert!(is_owner_only(&home), "the next call finished it");
            let _ = std::fs::remove_dir_all(&dir);
        }

        /// The review's gap: a handle opened before the DACL outlives it. The file is owner-only the
        /// moment it exists, with nothing set afterwards.
        #[test]
        fn a_new_private_file_is_closed_from_its_creation() {
            let dir = scratch();
            let file = dir.join("secret");
            let mut handle = create_new_private(&file).unwrap();
            assert!(is_owner_only(&file));
            assert_eq!(std::fs::metadata(&file).unwrap().len(), 0);
            io::Write::write_all(&mut handle, b"held").unwrap();
            drop(handle);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "held");
            std::fs::remove_file(&file).unwrap();
            assert!(std::fs::remove_dir_all(&dir).is_ok());
        }

        #[test]
        fn a_new_private_file_refuses_what_is_already_there() {
            let dir = scratch();
            let file = dir.join("secret");
            std::fs::write(&file, "planted").unwrap();
            let e = create_new_private(&file).unwrap_err();
            assert_eq!(e.kind(), io::ErrorKind::AlreadyExists);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "planted");
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn a_new_file_the_app_could_not_open_takes_its_folders_acl() {
            let dir = scratch();
            let file = dir.join("secret");
            let sddl = owner_file_sddl(&own_sid().unwrap()).unwrap();
            let mut handle = create_under(&file, &sddl, |_| false).unwrap();
            assert!(!Current::read(&file).unwrap().protected);
            io::Write::write_all(&mut handle, b"held").unwrap();
            drop(handle);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "held");
            let _ = std::fs::remove_dir_all(&dir);
        }

        /// The fallback: no descriptor to create with, and the file is still made and still closed.
        #[test]
        fn a_descriptor_that_cannot_be_used_still_creates_the_file() {
            let dir = scratch();
            let file = dir.join("secret");
            let mut handle = create_or_fall_back(&file, Ok("not an sddl".into())).unwrap();
            io::Write::write_all(&mut handle, b"held").unwrap();
            drop(handle);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "held");
            assert!(is_owner_only(&file), "the old way still closes it");
            let unknown_user = Err(io::Error::other("no SID"));
            let other = dir.join("other");
            drop(create_or_fall_back(&other, unknown_user).unwrap());
            assert!(other.is_file());
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn a_path_that_cannot_take_an_acl_stops_nothing() {
            let dir = scratch();
            restrict_file(&dir.join("absent"));
            restrict_folder(&dir.join("absent"));
            let sddl = owner_file_sddl(&own_sid().unwrap()).unwrap();
            assert!(apply(&dir.join("absent"), &sddl, |_| true).is_err());
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}
