# B423 stranger test, inside Windows Sandbox: a clean Windows with no Claude Code.
# Installs the Mizar installer silently, starts it, takes timed screenshots, collects the log,
# then shuts the sandbox down. Reads <Desktop>\in, writes <Desktop>\out (both mapped by sandbox.mjs).
$ErrorActionPreference = "Continue"
$desk = [Environment]::GetFolderPath("Desktop")
$in = Join-Path $desk "in"
$out = Join-Path $desk "out"
$log = Join-Path $out "run.log"
function Note($m) { "$(Get-Date -Format HH:mm:ss.fff) $m" | Out-File -Append -Encoding utf8 $log }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save((Join-Path $out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose(); Note "shot $name ($($b.Width)x$($b.Height))"
}
Note "start; claude on PATH: $([bool](Get-Command claude -ErrorAction SilentlyContinue)); WebView2: $(Test-Path 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application')"
$setup = Get-ChildItem $in -Filter *setup.exe | Select-Object -First 1
if (-not $setup) { Note "no installer in $in"; Stop-Computer -Force; exit }
$t0 = Get-Date
$p = Start-Process $setup.FullName -ArgumentList "/S" -PassThru -Wait
Note "installer exit $($p.ExitCode) in $([int]((Get-Date)-$t0).TotalMilliseconds) ms"
# B557: the per-user NSIS install goes to %LOCALAPPDATA%\<ProductName>, and the exe is named after
# the Cargo package (claude-launcher.exe) unless mainBinaryName is set - look for either name.
$exe = Get-ChildItem "$env:LOCALAPPDATA", "$env:ProgramFiles" -Recurse -Include claude-launcher.exe, Mizar.exe -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -notmatch '\\Temp\\' } | Select-Object -First 1
Note "exe: $($exe.FullName)"
if ($exe) {
  # B556: the session host must sit beside the app, or every session falls back to the direct host.
  Note "session host beside the app: $(Test-Path (Join-Path $exe.DirectoryName 'claude-session-host.exe'))"
  Note "installed files: $((Get-ChildItem $exe.DirectoryName -Recurse -File | ForEach-Object { $_.FullName.Substring($exe.DirectoryName.Length + 1) }) -join ', ')"
  $t1 = Get-Date
  $app = Start-Process $exe.FullName -PassThru
  $shown = $null
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    $app.Refresh()
    if ($app.MainWindowHandle -ne 0) { $shown = [int]((Get-Date)-$t1).TotalMilliseconds; break }
  }
  Note "window after $shown ms (title: $($app.MainWindowTitle))"
  Start-Sleep -Seconds 4; Shot "01-first-window"
  Start-Sleep -Seconds 10; Shot "02-after-15s"
  Note "app alive: $(-not $app.HasExited); working set MB: $([int]($app.WorkingSet64/1MB))"
  Get-ChildItem "$env:APPDATA", "$env:LOCALAPPDATA" -Recurse -Filter *.log -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match 'mizar|coorbit|launcher' } |
    ForEach-Object { Copy-Item $_.FullName (Join-Path $out ("log-" + $_.Name)) -ErrorAction SilentlyContinue; Note "log $($_.FullName)" }
  Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue
}
Note "done"
Stop-Computer -Force
