//! B385: macOS listed no background sessions (only the Windows host answered); tmux's listing
//! now feeds "Running in background".
use super::*;

#[test]
fn the_listing_asks_for_the_six_fields_on_the_launcher_socket() {
    let args = listed_sessions_args("claude-launcher", Path::new("/mock/tmux.conf"));
    assert!(args.windows(2).any(|w| w[0] == "-L" && w[1] == "claude-launcher"));
    assert_eq!(args[args.len() - 2], "-F");
    assert_eq!(
        args[args.len() - 1],
        "#{session_name}\t#{session_created}\t#{pane_pid}\t#{pid}\t#{pane_dead}\t#{pane_current_path}"
    );
}

#[test]
fn launcher_sessions_are_read_and_anything_else_is_left_out() {
    let listing = [
        "lc-1b2c3d4e-0000-4000-8000-000000000001\t1761400000\t4242\t900\t0\t/mock/alpha",
        "lc-1b2c3d4e-0000-4000-8000-000000000002\t1761300000\t4343\t900\t1\t",
        "scratch\t1761400000\t1\t900\t0\t/mock",
        "lc-not-a-uuid\t1761400000\t1\t900\t0\t/mock",
        "lc-1b2c3d4e-0000-4000-8000-000000000003\tnot-a-time\t1\t900\t0\t/mock",
        "",
    ]
    .join("\n");
    let got = parse_listed_sessions(&listing);
    assert_eq!(got.len(), 2);
    assert_eq!(
        got[0],
        ListedSession {
            uuid: "1b2c3d4e-0000-4000-8000-000000000001".into(),
            created_s: 1_761_400_000,
            pane_pid: Some(4242),
            server_pid: Some(900),
            dead: false,
            cwd: Some("/mock/alpha".into()),
        }
    );
    assert!(got[1].dead);
    assert_eq!(got[1].cwd, None);
}
