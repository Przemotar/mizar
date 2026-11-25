# B599 stranger test, inside Windows Sandbox: a clean Windows with no Claude Code. Installs Mizar,
# presses "Install Claude Code" on the not-found screen (UI Automation), and checks that the
# installer's PowerShell window installs Claude Code and that Mizar's screen then closes by itself.
# Reads <Desktop>\in, writes <Desktop>\out (sandbox.mjs --script install-claude.ps1).
$ErrorActionPreference = "Continue"
$desk = [Environment]::GetFolderPath("Desktop")
$in = Join-Path $desk "in"
$out = Join-Path $desk "out"
$log = Join-Path $out "install-claude.log"
function Note($m) { "$(Get-Date -Format HH:mm:ss.fff) $m" | Out-File -Append -Encoding utf8 $log }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save((Join-Path $out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose(); Note "shot $name"
}
function Find($root, $name) {
  $c = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $name)
  return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $c)
}
$claude = Join-Path $env:USERPROFILE ".local\bin\claude.exe"
Note "start; claude.exe present: $(Test-Path $claude)"
$setup = Get-ChildItem $in -Filter *setup.exe | Select-Object -First 1
$p = Start-Process $setup.FullName -ArgumentList "/S" -PassThru -Wait
Note "installer exit $($p.ExitCode)"
$exe = Get-ChildItem "$env:LOCALAPPDATA" -Recurse -Include claude-launcher.exe, Mizar.exe -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -notmatch '\\Temp\\' } | Select-Object -First 1
$app = Start-Process $exe.FullName -PassThru
for ($i = 0; $i -lt 60 -and $app.MainWindowHandle -eq 0; $i++) { Start-Sleep -Milliseconds 500; $app.Refresh() }
Start-Sleep -Seconds 4
$root = [System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
$btn = $null
for ($i = 0; $i -lt 40 -and -not $btn; $i++) { $btn = Find $root "Install Claude Code"; if (-not $btn) { Start-Sleep -Milliseconds 500 } }
Note "Install button found: $([bool]$btn)"
Shot "01-not-found"
$before = @(Get-Process powershell -ErrorAction SilentlyContinue).Count
if ($btn) { $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); Note "Install pressed" }
Start-Sleep -Seconds 5
Note "PowerShell windows: $before -> $(@(Get-Process powershell -ErrorAction SilentlyContinue).Count)"
Shot "02-installer-window"
$t0 = Get-Date
while (-not (Test-Path $claude) -and ((Get-Date) - $t0).TotalSeconds -lt 420) { Start-Sleep -Seconds 2 }
Note "claude.exe after $([int]((Get-Date)-$t0).TotalSeconds) s: $(Test-Path $claude)"
Start-Sleep -Seconds 15
Shot "03-after-install"
$gate = Find $root "Claude Code not found"
Note "Mizar's not-found screen still open: $([bool]$gate)"
Get-ChildItem "$env:LOCALAPPDATA" -Recurse -Filter Mizar.log -ErrorAction SilentlyContinue |
  ForEach-Object { Copy-Item $_.FullName (Join-Path $out "log-Mizar.log") -ErrorAction SilentlyContinue }
Note "done"
Stop-Computer -Force
