# Sidecar ConPTY (Windows x64)

Why it is here: the ConPTY built into Windows 10 strips bracketed-paste markers (`ESC[200~` / `ESC[201~`)
from what a terminal writes, so Claude Code sees a long paste as several ~1 KB reads and makes one
"[Pasted text #N]" block per read. The ConPTY that Windows Terminal ships passes the markers through,
and the paste arrives as ONE block (measured on Windows 10 19045 with Claude Code 2.1.280, T1772).

`portable-pty` already loads a `conpty.dll` found next to the executable before the one in
`kernel32.dll`; `conpty.dll` starts `x64/OpenConsole.exe` from its own directory. `build.rs` copies
both files next to the built binaries (`target/<profile>/`), and `tauri.conf.json` bundles them for
the installer. The session host runs from a versioned copy elsewhere, so `host_client::versioned_copy`
copies the pair beside that copy, and the host searches only its own folder and System32. Without them the launcher falls back to the system ConPTY and types long text in
slices (`src/pty.rs`, `paste_markers_reach_child`).

| File | Source | SHA-256 |
|---|---|---|
| `conpty.dll` | `runtimes/win-x64/native/conpty.dll` | `39fba2713e2495117b1591ae8c32a3b904bea7aa66069cf7815e2844c76d75d8` |
| `x64/OpenConsole.exe` | `build/native/runtimes/x64/OpenConsole.exe` | `b7fd936c2668b87b9ecf7b3366dc6568afc1c6f981874cba3e955a1c35cf8160` |

Package: Microsoft.Windows.Console.ConPTY 1.24.260710001 (MIT, see `LICENSE`). To update: download the
`.nupkg` from nuget.org, unzip it, copy the two files above, update this table.
