$ErrorActionPreference = 'SilentlyContinue'
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\MossCockpit'
Get-Process -Name 'MossCockpit' -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.Id -Force }
$oldNode = Join-Path $installDir 'runtime\node.exe'
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -eq $oldNode } | ForEach-Object { & taskkill /PID $_.ProcessId /T /F 2>&1 | Out-Null }
Start-Sleep -Milliseconds 500
$shortcuts = @((Join-Path ([Environment]::GetFolderPath('Desktop')) 'MOSS 驾驶舱.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) 'MOSS 驾驶舱.lnk'))
foreach ($s in $shortcuts) { if (Test-Path -LiteralPath $s) { Remove-Item -LiteralPath $s -Force } }
if (Test-Path -LiteralPath $installDir) { Remove-Item -LiteralPath $installDir -Recurse -Force }
Write-Output 'MOSS 驾驶舱已卸载。本地配置备份保留在 %LOCALAPPDATA%\\MossCockpit。'
