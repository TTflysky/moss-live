$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root 'publish'
$stage = Join-Path $outDir 'MossCockpit'
if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

# 1) icon (PNG-in-ICO container)
$png = [IO.File]::ReadAllBytes((Join-Path $root 'icons\icon-192.png'))
$ms = New-Object IO.MemoryStream; $bw = New-Object IO.BinaryWriter($ms)
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]1)
$bw.Write([byte]192); $bw.Write([byte]192); $bw.Write([byte]0); $bw.Write([byte]0); $bw.Write([uint16]1); $bw.Write([uint16]32)
$bw.Write([uint32]$png.Length); $bw.Write([uint32]22); $bw.Write($png); $bw.Flush()
$icon = Join-Path $stage 'moss-cockpit.ico'
[IO.File]::WriteAllBytes($icon, $ms.ToArray())

# 2) C# launcher
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $csc /nologo /target:winexe /platform:anycpu /optimize+ /out:"$stage\MossCockpit.exe" /win32icon:"$icon" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll (Join-Path $PSScriptRoot 'MossCockpit.cs')
if ($LASTEXITCODE -ne 0) { throw 'launcher compile failed' }

# 3) bundled Node runtime (no Python/Node install needed on target)
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'runtime'), (Join-Path $stage 'app\desktop') | Out-Null
$node = (Get-Command node -ErrorAction Stop).Source
Copy-Item -LiteralPath $node -Destination (Join-Path $stage 'runtime\node.exe') -Force

# 4) app files
$dd = Join-Path $stage 'app\desktop'
& (Join-Path $root 'desktop\build-worker.ps1') -OutputPath (Join-Path $dd 'DesktopWorker.exe')
$desktopItems = @('tasks.mjs','native.mjs','moss-pc-agent.mjs','dsh-sdk-bridge.mjs','mcp-bridge.mjs','read-dsh-current-model.mjs','ui-daemon.ps1','ui-tools.ps1','cockpit.html','cockpit.css','cockpit.js','config.example.json','setup-dsh-sdk-profile.ps1','open-console.mjs')
foreach ($item in $desktopItems) { Copy-Item -LiteralPath (Join-Path $root "desktop\$item") -Destination (Join-Path $dd $item) -Force }
Copy-Item -LiteralPath (Join-Path $root 'desktop\skydive-pc') -Destination (Join-Path $dd 'skydive-pc') -Recurse -Force -Exclude 'test'
Copy-Item -LiteralPath (Join-Path $root 'docs') -Destination (Join-Path $stage 'app\docs') -Recurse -Force
Copy-Item -LiteralPath (Join-Path $root 'README.md') -Destination (Join-Path $stage 'app\README.md') -Force
Copy-Item -LiteralPath (Join-Path $root 'LICENSE'), (Join-Path $root 'THIRD_PARTY_NOTICES.md') -Destination $stage -Force
Copy-Item -LiteralPath (Join-Path $root 'LICENSE'), (Join-Path $root 'THIRD_PARTY_NOTICES.md') -Destination (Join-Path $stage 'app') -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'install.ps1'), (Join-Path $PSScriptRoot 'uninstall.ps1') -Destination $stage -Force

# 5) 7-Zip SFX payload + config
$seven = 'C:\Program Files\7-Zip\7z.exe'
$sfx = 'C:\Program Files\7-Zip\7z.sfx'
$payload = Join-Path $outDir 'payload.7z'
if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload -Force }
Push-Location $stage
try { & $seven a -t7z -mx=3 -mmt=on $payload '.\*' | Out-Null } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw '7z payload failed' }
$sfxConfig = Join-Path $outDir 'sfx-config.txt'
$cfgText = ";!@Install@!UTF-8!`r`nTitle=`"MOSS Cockpit Setup`"`r`nBeginPrompt=`"Install MOSS Cockpit to your user account now?`"`r`nProgress=`"yes`"`r`nRunProgram=`"powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File install.ps1`"`r`n;!@InstallEnd@!`r`n"
[IO.File]::WriteAllText($sfxConfig, $cfgText, (New-Object Text.UTF8Encoding($false)))
$setup = Join-Path $outDir 'MOSS-Cockpit-Setup.exe'
$outStream = [IO.File]::Create($setup)
try {
  foreach ($part in @($sfx, $sfxConfig, $payload)) {
    $bytes = [IO.File]::ReadAllBytes($part)
    $outStream.Write($bytes, 0, $bytes.Length)
  }
} finally { $outStream.Close() }
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $setup).Hash
[IO.File]::WriteAllText((Join-Path $outDir 'MOSS-Cockpit-Setup.sha256.txt'), "$hash  MOSS-Cockpit-Setup.exe`r`n", (New-Object Text.UTF8Encoding($false)))
$zip = Join-Path $outDir 'MOSS-Cockpit-Portable.zip'
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -Path "$stage\*" -DestinationPath $zip -Force
"SETUP  $setup  $([math]::Round((Get-Item $setup).Length/1MB,1)) MB"
"ZIP    $zip  $([math]::Round((Get-Item $zip).Length/1MB,1)) MB"
"SHA256 $hash"
"STAGE  $stage"
