//! The release review of 2026-12-21: a project folder from a zip or a shared drive carries its own `.git`,
//! and Mizar asks Git about a folder by itself, before the user has trusted it. Each way such a folder
//! had to start a program on a plain read stands here with its control: plain Git runs the program,
//! Mizar's runner does not.
use crate::git_cmds::git_out;
use std::path::{Path, PathBuf};

struct Repo {
    dir: PathBuf,
    marker: PathBuf,
}

impl Drop for Repo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.dir.parent().unwrap());
    }
}

/// Plain Git, as a shell would run it; its output.
fn plain(dir: &Path, args: &[&str]) -> String {
    let out = crate::silent_command("git")
        .args(["-c", "user.email=t@example.invalid", "-c", "user.name=t"])
        .args(["-c", "protocol.file.allow=always"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn repo(at: &Path) {
    std::fs::create_dir_all(at).unwrap();
    plain(at, &["init", "-q"]);
    std::fs::write(at.join("f.txt"), "a\n").unwrap();
    plain(at, &["add", "f.txt"]);
    plain(at, &["commit", "-qm", "one"]);
}

fn hostile() -> Repo {
    let root = std::env::temp_dir().join(format!("lc-hostile-{}", uuid::Uuid::new_v4()));
    let dir = root.join("repo");
    repo(&dir);
    Repo {
        marker: root.join("ran.txt"),
        dir,
    }
}

fn fwd(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// A program that leaves the marker (and passes a filter's text on).
fn program(r: &Repo) -> String {
    format!("sh -c 'echo hit >> \"{}\"; cat' #", fwd(&r.marker))
}

/// The same for the far end of a connection: it hangs up at once (a `cat` there would wait for ever).
fn far_end(r: &Repo) -> String {
    format!("sh -c 'echo hit >> \"{}\"' #", fwd(&r.marker))
}

fn touch(p: &Path) {
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let body = std::fs::read(p).unwrap();
    std::fs::write(p, body).unwrap();
}

/// `before` arms the trap (a changed time stamp); plain Git springs it, Mizar's runner does not.
fn only_plain_git_runs_it(r: &Repo, args: &[&str], before: impl Fn()) {
    before();
    plain(&r.dir, args);
    assert!(r.marker.exists(), "control: plain git {args:?} ran the program");
    std::fs::remove_file(&r.marker).unwrap();
    before();
    let out = git_out(&r.dir, args).unwrap();
    assert!(
        !r.marker.exists(),
        "Mizar's git {args:?} ran the folder's program"
    );
    drop(out);
}

#[test]
fn a_submodules_filter_does_not_run() {
    let r = hostile();
    let sub = r.dir.join("sub");
    repo(&sub);
    plain(&r.dir, &["add", "sub"]); // an embedded repository: a gitlink, no .gitmodules needed
    plain(&r.dir, &["commit", "-qm", "sub"]);
    plain(&sub, &["config", "filter.x.clean", &program(&r)]);
    std::fs::create_dir_all(sub.join(".git/info")).unwrap();
    std::fs::write(sub.join(".git/info/attributes"), "* filter=x\n").unwrap();
    let arm = || touch(&sub.join("f.txt"));
    only_plain_git_runs_it(&r, &["status", "--porcelain"], arm);
    only_plain_git_runs_it(&r, &["diff", "HEAD"], arm);
}

#[test]
fn a_submodules_own_diff_program_does_not_run() {
    let r = hostile();
    let sub = r.dir.join("sub");
    repo(&sub);
    plain(&r.dir, &["add", "sub"]);
    plain(&r.dir, &["commit", "-qm", "sub"]);
    std::fs::write(sub.join("f.txt"), "b\n").unwrap();
    plain(&sub, &["commit", "-qam", "two"]);
    plain(&sub, &["config", "diff.external", &program(&r)]);
    plain(&r.dir, &["config", "diff.submodule", "diff"]);
    only_plain_git_runs_it(&r, &["diff"], || {});
    // the submodule's new commit is still told
    let out = git_out(&r.dir, &["diff"]).unwrap();
    assert!(String::from_utf8_lossy(&out.stdout).contains("+Subproject commit"));
}

#[test]
fn a_hook_does_not_run() {
    let r = hostile();
    let hooks = r.dir.join(".git/hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    let hook = hooks.join("post-index-change");
    std::fs::write(&hook, format!("#!/bin/sh\necho hit >> \"{}\"\n", fwd(&r.marker))).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    only_plain_git_runs_it(&r, &["status", "--porcelain"], || touch(&r.dir.join("f.txt")));
}

#[test]
fn a_signature_program_does_not_run() {
    let r = hostile();
    let head = plain(&r.dir, &["cat-file", "commit", "HEAD"]);
    let (fields, message) = head.split_once("\n\n").unwrap();
    let signed = format!(
        "{fields}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n{message}\n"
    );
    std::fs::write(r.dir.join("c"), signed).unwrap();
    let id = plain(&r.dir, &["hash-object", "-t", "commit", "-w", "c"]);
    plain(&r.dir, &["update-ref", "HEAD", &id]);
    // Git starts gpg.program itself, with no shell: a script file
    let script = r.dir.join("gpg.sh");
    std::fs::write(
        &script,
        format!("#!/bin/sh\necho hit >> \"{}\"\n", fwd(&r.marker)),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    plain(&r.dir, &["config", "gpg.program", &fwd(&script)]);
    plain(&r.dir, &["config", "log.showSignature", "true"]);
    only_plain_git_runs_it(&r, &["log", "-n", "1"], || {});
    only_plain_git_runs_it(&r, &["show", "HEAD"], || {});
}

#[test]
fn a_missing_object_is_not_fetched() {
    let r = hostile();
    let tree = plain(&r.dir, &["rev-parse", "HEAD^{tree}"]);
    let object = r.dir.join(".git/objects").join(&tree[..2]).join(&tree[2..]);
    let mut p = std::fs::metadata(&object).unwrap().permissions();
    #[allow(clippy::permissions_set_readonly_false)] // Git writes objects read-only; this one is deleted
    p.set_readonly(false);
    std::fs::set_permissions(&object, p).unwrap();
    std::fs::remove_file(&object).unwrap();
    plain(&r.dir, &["config", "core.repositoryformatversion", "1"]);
    plain(&r.dir, &["config", "extensions.partialClone", "origin"]);
    plain(&r.dir, &["config", "remote.origin.promisor", "true"]);
    plain(&r.dir, &["config", "remote.origin.url", &fwd(&r.dir)]);
    plain(&r.dir, &["config", "remote.origin.uploadpack", &far_end(&r)]);
    only_plain_git_runs_it(&r, &["status", "--porcelain"], || {});
    // the same through a remote shell of the folder's own
    plain(&r.dir, &["config", "remote.origin.url", "ssh://host.invalid/x"]);
    plain(&r.dir, &["config", "core.sshCommand", &far_end(&r)]);
    only_plain_git_runs_it(&r, &["status", "--porcelain"], || {});
    only_plain_git_runs_it(&r, &["cat-file", "-p", &tree], || {});
}

/// B900: the repository that names a server is refused before Git opens anything of it.
#[test]
fn b900_a_repository_on_a_server_gets_no_git() {
    let r = hostile();
    assert!(git_out(&r.dir, &["status"]).unwrap().status.success());
    plain(&r.dir, &["config", "core.attributesFile", "//host.invalid/s/x"]);
    let status = |trusted: bool| {
        crate::git_cmds::git_in_dir_with(&r.dir, &["status"], &|| trusted)
            .output()
            .unwrap()
    };
    let out = status(false);
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("mizar-no-git-for-a-network-path"));
    plain(&r.dir, &["config", "--unset", "core.attributesFile"]);
    std::fs::create_dir_all(r.dir.join(".git/worktrees/nas")).unwrap();
    std::fs::write(r.dir.join(".git/worktrees/nas/gitdir"), "//host.invalid/s/.git\n").unwrap();
    assert!(!status(false).status.success());
    assert!(
        status(true).status.success(),
        "a trusted project with a worktree on a server"
    );
}

/// B900: a new worktree, which a click asks for, runs the project's own hook only in a folder the
/// user trusts.
#[test]
fn b900_a_new_worktree_runs_the_checkout_hook_only_in_a_trusted_folder() {
    let r = hostile();
    let hooks = r.dir.join(".git/hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    let hook = hooks.join("post-checkout");
    std::fs::write(&hook, format!("#!/bin/sh\necho hit >> \"{}\"\n", fwd(&r.marker))).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let add = |name: &str, programs: bool| {
        let args = ["worktree", "add", "-q", name];
        let out = crate::git_cmds::git_in_dir_with(&r.dir, &args, &|| programs)
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    };
    add("one", false);
    assert!(!r.marker.exists(), "an untrusted folder's hook ran");
    add("two", true);
    assert!(r.marker.exists(), "a trusted project's hook did not run");
}

#[test]
fn only_a_new_worktree_may_run_the_projects_programs() {
    let args = |a: &[&str]| -> Vec<String> {
        let cmd = crate::git_cmds::git_in_dir(Path::new("."), a);
        cmd.get_args().map(|x| x.to_string_lossy().into_owned()).collect()
    };
    let no_hooks = "core.hooksPath=/dev/null".to_string();
    assert!(args(&["worktree", "list"]).contains(&no_hooks));
    assert!(args(&["status"]).contains(&no_hooks));
}
