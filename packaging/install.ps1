param(
  [switch]$NoPrompt,
  [switch]$NoLaunch
)
$ErrorActionPreference = 'Stop'
try { Add-Type -AssemblyName System.Windows.Forms } catch {}
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\MossCockpit'
$logDir = Join-Path $env:LOCALAPPDATA 'MossCockpit'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logPath = Join-Path $logDir 'install.log'
function Write-InstallLog([string]$m) {
  try { Add-Content -LiteralPath $logPath -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $m) -Encoding UTF8 } catch {}
}
try {
  Write-InstallLog "install from $PSScriptRoot to $installDir"
  # Stop previous copy if present (launcher and its bundled node agent).
  Get-Process -Name 'MossCockpit' -ErrorAction SilentlyContinue | ForEach-Object { try { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue } catch {} }
  $oldNode = Join-Path $installDir 'runtime\node.exe'
  if (Test-Path -LiteralPath $oldNode) {
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -eq $oldNode } | ForEach-Object { try { & taskkill /PID $_.ProcessId /T /F 2>&1 | Out-Null } catch {} }
  }
  Start-Sleep -Milliseconds 500
  New-Item -ItemType Directory -Force -Path $installDir | Out-Null
  # Copy payload (everything extracted by the installer).
  Get-ChildItem -LiteralPath $PSScriptRoot -Force | ForEach-Object {
    if ($_.Name -in @('install.ps1','uninstall.ps1','payload.7z')) { return }
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $installDir $_.Name) -Recurse -Force
  }
  # Keep uninstaller available inside install dir too.
  foreach ($n in @('uninstall.ps1')) {
    $p = Join-Path $PSScriptRoot $n
    if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $installDir $n) -Force }
  }
  # Desktop + Start Menu shortcuts.
  $exe = Join-Path $installDir 'MossCockpit.exe'
  $icon = Join-Path $installDir 'moss-cockpit.ico'
  $desktop = [Environment]::GetFolderPath('Desktop')
  $shortcutPath = Join-Path $desktop 'MOSS 驾驶舱.lnk'
  $ws = New-Object -ComObject WScript.Shell
  foreach ($lnk in @($shortcutPath, (Join-Path ([Environment]::GetFolderPath('Programs')) 'MOSS 驾驶舱.lnk'))) {
    $dir = Split-Path -Parent $lnk
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $sc = $ws.CreateShortcut($lnk)
    $sc.TargetPath = $exe
    $sc.WorkingDirectory = $installDir
    $sc.IconLocation = "$icon,0"
    $sc.Description = 'MOSS 实时语音 · PC 驾驶舱（一键启动电脑端 Agent 并打开驾驶舱）'
    $sc.Save()
  }
  Write-InstallLog "shortcuts created: $shortcutPath"
  # Initialize the dedicated DSH SDK profile when DSH's sdk profile exists.
  $sdkPatch = Join-Path $env:USERPROFILE '.dsh\profiles\sdk\cordis.patch.yml'
  $profileOk = $false
  if (Test-Path -LiteralPath $sdkPatch) {
    $setup = Join-Path $installDir 'app\desktop\setup-dsh-sdk-profile.ps1'
    $node = Join-Path $installDir 'runtime\node.exe'
    $mcpDir = Join-Path $installDir 'app\desktop'
    try {
      $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setup -MossPcDir $mcpDir -NodePath $node 2>&1 | Out-String
      Write-InstallLog ('profile setup: ' + $out.Trim())
      $profileOk = ($LASTEXITCODE -eq 0)
    } catch { Write-InstallLog ('profile setup failed: ' + $_.Exception.Message) }
  } else {
    Write-InstallLog 'DSH sdk profile not found; skipped profile setup (install DSH desktop first, then run app\desktop\setup-dsh-sdk-profile.ps1)'
  }
  if ($NoPrompt) {
    if (-not $NoLaunch) { Start-Process -FilePath $exe -WorkingDirectory $installDir }
  } else {
    $msg = "MOSS 驾驶舱安装完成！`n`n安装位置：$installDir`n桌面已创建「MOSS 驾驶舱」快捷方式。`n`n使用许可：下载、安装、运行、复制、修改和非商业分发可直接使用；商业使用必须事先获得作者 @tang-changxu 明确的书面许可。详见安装目录 LICENSE 与 THIRD_PARTY_NOTICES.md。`n`n首次启动会弹出配置窗口，请填写 Token、DSH 启动命令与模型策略。`n`n是否现在启动？"
    if (-not $profileOk -and (Test-Path -LiteralPath $sdkPatch)) { $msg += "`n`n提示：DSH profile 初始化未成功，可打开日志查看：$logPath" }
    $ans = [System.Windows.Forms.MessageBox]::Show($msg, 'MOSS 驾驶舱', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Information)
    if ($ans -eq [System.Windows.Forms.DialogResult]::Yes) { Start-Process -FilePath $exe -WorkingDirectory $installDir }
  }
  Write-InstallLog 'install complete'
} catch {
  Write-InstallLog ('ERROR: ' + $_.Exception.Message)
  if (-not $NoPrompt) {
    try { [System.Windows.Forms.MessageBox]::Show("安装失败：$($_.Exception.Message)`n`n详情见：$logPath", 'MOSS 驾驶舱', 'OK', 'Error') | Out-Null } catch {}
  }
  exit 1
}
