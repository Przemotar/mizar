# B424 update proof, inside Windows Sandbox: an OLDER installed Mizar takes a NEWER release from a
# feed, by itself. Reads <Desktop>\in (old-setup.exe, the new installer, latest.json, its .sig files),
# writes <Desktop>\out\update.log. The feed is served from inside the sandbox on 127.0.0.1, so no
# firewall prompt ever reaches the host; latest.json names that address (sandbox-update.mjs).
$ErrorActionPreference = "Continue"
$desk = [Environment]::GetFolderPath("Desktop")
$in = Join-Path $desk "in"
$out = Join-Path $desk "out"
$log = Join-Path $out "update.log"
function Note($m) { "$(Get-Date -Format HH:mm:ss.fff) $m" | Out-File -Append -Encoding utf8 $log }
# The product folder: Mizar since 0.2; 0.1.x installed as Coorbit (the update renames it).
function ExeIn($name) { Get-ChildItem "$env:LOCALAPPDATA\$name" -Filter claude-launcher.exe -ErrorAction SilentlyContinue | Select-Object -First 1 }
function ExeVersion($name = "Mizar") {
  $e = ExeIn $name
  if ($e) { return $e.VersionInfo.ProductVersion } else { return "none" }
}
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save((Join-Path $out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose(); Note "shot $name"
}

# 1. the feed: a tiny static server on 127.0.0.1:8765 over the in folder
$feed = Start-Job -ScriptBlock {
  param($root)
  $l = New-Object System.Net.HttpListener
  $l.Prefixes.Add("http://127.0.0.1:8765/")
  $l.Start()
  while ($l.IsListening) {
    $c = $l.GetContext()
    $p = Join-Path $root ($c.Request.Url.AbsolutePath.TrimStart("/"))
    if (Test-Path $p -PathType Leaf) {
      $b = [System.IO.File]::ReadAllBytes($p)
      $c.Response.ContentLength64 = $b.Length
      $c.Response.OutputStream.Write($b, 0, $b.Length)
    } else { $c.Response.StatusCode = 404 }
    $c.Response.Close()
  }
} -ArgumentList $in
Start-Sleep -Seconds 2
Note "feed answers latest.json: $((Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8765/latest.json).StatusCode)"

# 2. the old release, installed as a stranger would. 0.1.97 and 0.1.98 were built importing the VC++
# runtime (B595), so a machine that ran them had it: `vcredist.flag` installs it first.
if (Test-Path (Join-Path $in "vcredist.flag")) {
  $vc = Join-Path $env:TEMP "vc_redist.x64.exe"
  try {
    Invoke-WebRequest -UseBasicParsing https://aka.ms/vs/17/release/vc_redist.x64.exe -OutFile $vc
    $v = Start-Process $vc -ArgumentList "/install", "/quiet", "/norestart" -PassThru -Wait
    Note "VC++ runtime installed (exit $($v.ExitCode))"
  } catch { Note "VC++ runtime: $($_.Exception.Message)" }
}
$old = Join-Path $in "old-setup.exe"
$p = Start-Process $old -ArgumentList "/S" -PassThru -Wait
$oldName = if (ExeIn "Mizar") { "Mizar" } elseif (ExeIn "Coorbit") { "Coorbit" } else { "Mizar" }
$oldVersion = ExeVersion $oldName
Note "old installer exit $($p.ExitCode); installed $oldName $oldVersion"
$exe = Join-Path "$env:LOCALAPPDATA\$oldName" "claude-launcher.exe"
$oldId = if ($oldName -eq "Coorbit") { "com.ptarkowski.coorbit" } else { "com.ptarkowski.mizar" }

# 3. started with the feed address and the UI driver (to press Restart the way he would)
$env:LC_UPDATE_ENDPOINT = "http://127.0.0.1:8765/latest.json"
$env:LC_AUDIT_DRIVER = "1"
$app = Start-Process $exe -PassThru
Note "old app started (pid $($app.Id))"

# 4. the automatic check (15 s after start) finds the release and downloads it by itself
$tokenFile = Join-Path $env:APPDATA "$oldId\control-token-1436"
$ready = $false
for ($i = 0; $i -lt 90; $i++) {
  Start-Sleep -Seconds 2
  if (-not (Test-Path $tokenFile)) { continue }
  $tok = (Get-Content $tokenFile -Raw).Trim()
  try {
    $r = Invoke-RestMethod -Method Post -Uri http://127.0.0.1:1436/ui/query -Headers @{ "X-Launcher-Token" = $tok } -ContentType "application/json" -Body '{"selector":"[data-testid=release-update-chip]"}'
    if ($r.text -match "(?i)restart") { $ready = $true; Note "chip says: $($r.text)"; break }
    if ($i % 10 -eq 0) { Note "chip: $($r.text)" }
  } catch { if ($i % 10 -eq 0) { Note "query: $($_.Exception.Message)" } }
}
Get-ChildItem "$env:LOCALAPPDATA" -Recurse -Include Mizar.log, Coorbit.log -ErrorAction SilentlyContinue | Select-Object -First 1 |
  ForEach-Object { Get-Content $_.FullName | Select-String -Pattern "update" | Select-Object -Last 5 | ForEach-Object { Note "log: $($_.Line)" } }
Note "downloaded and ready to restart: $ready"
Shot "update-1-old-app"

# 5. Restart: the app exits, the installer takes over, the new version starts
if ($ready) {
  try {
    Invoke-RestMethod -Method Post -Uri http://127.0.0.1:1436/ui/click -Headers @{ "X-Launcher-Token" = $tok } -ContentType "application/json" -Body '{"selector":"[data-testid=release-update-chip]","force":true}' | Out-Null
    Start-Sleep -Seconds 3
    Invoke-RestMethod -Method Post -Uri http://127.0.0.1:1436/ui/click -Headers @{ "X-Launcher-Token" = $tok } -ContentType "application/json" -Body '{"selector":"[data-testid=update-primary]","force":true}' | Out-Null
    Note "Restart pressed"
  } catch { Note "press: $($_.Exception.Message)" }
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 2
    $v = ExeVersion
    $running = Get-Process claude-launcher -ErrorAction SilentlyContinue
    if ($v -ne $null -and $v -ne "none" -and $v -ne $oldVersion -and $running) { break }
  }
  Note "installed version after the update: $(ExeVersion); running: $([bool](Get-Process claude-launcher -ErrorAction SilentlyContinue)); running from: $((Get-Process claude-launcher -ErrorAction SilentlyContinue | Select-Object -First 1).Path)"
  Start-Sleep -Seconds 12
  Shot "update-2-new-app"
  # the renamed product's folders: copied from the old identifier on its first start (B279)
  $newCfg = Join-Path $env:APPDATA "com.ptarkowski.mizar"
  Note "new app folder: $(Test-Path $newCfg); migration marker: $(Test-Path (Join-Path $newCfg '.migration-complete')); old folder kept: $(Test-Path (Join-Path $env:APPDATA $oldId))"
  Note "old product still installed: $([bool](ExeIn 'Coorbit')) (Start menu: $((Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object Name) -join ', '))"
}
Get-ChildItem "$env:APPDATA", "$env:LOCALAPPDATA" -Recurse -Include Mizar.log, Coorbit.log -ErrorAction SilentlyContinue |
  ForEach-Object { Copy-Item $_.FullName (Join-Path $out ("update-" + $_.Name)) -ErrorAction SilentlyContinue }
Stop-Job $feed -ErrorAction SilentlyContinue
Note "done"
Stop-Computer -Force
