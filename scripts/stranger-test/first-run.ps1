# B848 first start, inside Windows Sandbox: a clean Windows with no Claude Code. Installs Mizar,
# presses "Install Claude Code" on the not-found screen, then walks the sign-in window a stranger
# meets next: Mizar's own Sign in (the browser opens on Claude's sign-in page), its Cancel, and
# Continue anyway. Nobody signs in (the sandbox has no account). The buttons are pressed through
# Mizar's UI driver channel (LC_AUDIT_DRIVER, as update.ps1), which finds them by test id.
# Reads <Desktop>\in, writes <Desktop>\out (sandbox.mjs --script first-run.ps1).
$ErrorActionPreference = "Continue"
$desk = [Environment]::GetFolderPath("Desktop")
$in = Join-Path $desk "in"
$out = Join-Path $desk "out"
$log = Join-Path $out "first-run.log"
function Note($m) { "$(Get-Date -Format HH:mm:ss.fff) $m" | Out-File -Append -Encoding utf8 $log }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save((Join-Path $out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose(); Note "shot $name"
}
$tokenFile = Join-Path $env:APPDATA "com.ptarkowski.mizar\control-token-1436"
function Ui($verb, $selector) {
  $tok = (Get-Content $tokenFile -Raw -ErrorAction SilentlyContinue)
  if (-not $tok) { return $null }
  $body = @{ selector = $selector; force = $true } | ConvertTo-Json -Compress
  try { return Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:1436/ui/$verb" -Headers @{ "X-Launcher-Token" = $tok.Trim() } -ContentType "application/json" -Body $body }
  catch { return $null }
}
function Seen($selector) { $r = Ui "query" $selector; return [bool]($r -and $r.ok -and $r.visible -ne $false) }
function WaitFor($selector, $seconds) {
  for ($i = 0; $i -lt $seconds; $i++) { if (Seen $selector) { return $true }; Start-Sleep -Seconds 1 }
  return $false
}
$claude = Join-Path $env:USERPROFILE ".local\bin\claude.exe"
Note "start; claude.exe present: $(Test-Path $claude)"
$setup = Get-ChildItem $in -Filter *setup.exe | Select-Object -First 1
$p = Start-Process $setup.FullName -ArgumentList "/S" -PassThru -Wait
Note "installer exit $($p.ExitCode)"
# the silent installer can return before the exe is in place: wait for it (per-user NSIS: %LOCALAPPDATA%\Mizar)
$exe = $null
for ($i = 0; $i -lt 60 -and -not $exe; $i++) {
  $exe = Get-ChildItem "$env:LOCALAPPDATA\Mizar", "$env:LOCALAPPDATA\Programs" -Recurse -Include claude-launcher.exe, Mizar.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $exe) { Start-Sleep -Seconds 1 }
}
Note "exe: $($exe.FullName)"
$env:LC_AUDIT_DRIVER = "1"
$app = Start-Process $exe.FullName -PassThru
Note "app started (pid $($app.Id))"
Note "not-found screen: $(WaitFor "[data-testid='claude-missing-gate']" 60)"
Shot "01-not-found"
$r = Ui "click" "[data-testid='claude-install-start']"; Note "Install pressed: $([bool]$r)"
Start-Sleep -Seconds 5
Shot "02-installer-window"
$t0 = Get-Date
while (-not (Test-Path $claude) -and ((Get-Date) - $t0).TotalSeconds -lt 420) { Start-Sleep -Seconds 2 }
Note "claude.exe after $([int]((Get-Date)-$t0).TotalSeconds) s: $(Test-Path $claude)"
# the sign-in window (B848): Sign in first
Note "sign-in window: $(WaitFor "[data-testid='auth-sign-in']" 90); not-found screen gone: $(-not (Seen "[data-testid='claude-missing-gate']")); terminal command shown: $(Seen "[data-testid='auth-login-command']")"
Shot "03-sign-in-window"
$browsersBefore = @(Get-Process msedge -ErrorAction SilentlyContinue).Count
$r = Ui "click" "[data-testid='auth-sign-in']"; Note "Sign in pressed: $([bool]$r)"
Note "waiting line: $(WaitFor "[data-testid='auth-signing']" 15)"
Start-Sleep -Seconds 10
Note "browser processes: $browsersBefore -> $(@(Get-Process msedge -ErrorAction SilentlyContinue).Count); copy-link shown: $(Seen "[data-testid='auth-sign-in-copy']")"
Shot "04-signing"
$r = Ui "click" "[data-testid='auth-sign-in-cancel']"; Note "Cancel sign-in pressed: $([bool]$r)"
Start-Sleep -Seconds 4
Note "after Cancel: Sign in back: $(Seen "[data-testid='auth-sign-in']"); an error line: $(Seen "[data-testid='auth-sign-in-error']")"
Shot "05-cancelled"
$r = Ui "click" "[data-testid='auth-continue']"; Note "Continue anyway pressed: $([bool]$r)"
Start-Sleep -Seconds 4
Note "the window gone: $(-not (Seen "[data-testid='auth-gate']"))"
Shot "06-main"
Get-ChildItem "$env:LOCALAPPDATA" -Recurse -Filter Mizar.log -ErrorAction SilentlyContinue |
  ForEach-Object { Copy-Item $_.FullName (Join-Path $out "log-Mizar.log") -ErrorAction SilentlyContinue }
Note "done"
Stop-Computer -Force
