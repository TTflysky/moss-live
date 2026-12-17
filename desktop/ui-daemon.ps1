param(
  [string]$TargetScript = (Join-Path $PSScriptRoot 'ui-tools.ps1')
)

# Persistent Windows action helper: one warm PowerShell process, JSON line in / JSON line out.
# The heavy assemblies and Win32 P/Invoke type are loaded once by a warm-up call.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$writer = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$writer.AutoFlush = $true
[Console]::OutputEncoding = $utf8

$paramMap = @{
  action = 'Action'; name = 'Name'; automationid = 'AutomationId'; index = 'Index'; max = 'Max'
  windowtitle = 'WindowTitle'; text = 'Text'; keys = 'Keys'; target = 'Target'; appargs = 'AppArgs'
  path = 'Path'; x = 'X'; y = 'Y'; x2 = 'X2'; y2 = 'Y2'; button = 'Button'; count = 'Count'
  delta = 'Delta'; durationms = 'DurationMs'; imagemax = 'ImageMax'
}

try {
  # Warm-up: load UIAutomation/WinForms/Drawing and compile MossWin32 once.
  $warm = & $TargetScript -Action 'screeninfo' 2>$null | Out-String
} catch { }

while ($true) {
  $line = $reader.ReadLine()
  if ($null -eq $line) { break }
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $req = $line | ConvertFrom-Json
    $splat = @{}
    foreach ($p in $req.PSObject.Properties) {
      $key = $p.Name.ToLowerInvariant()
      if ($paramMap.ContainsKey($key)) { $splat[$paramMap[$key]] = $p.Value }
    }
    if (-not $splat.ContainsKey('Action')) { $splat['Action'] = 'snapshot' }
    $out = & $TargetScript @splat 2>$null | Out-String
    $out = $out.Trim()
    if ([string]::IsNullOrWhiteSpace($out)) { $out = '{"ok":false,"error":"NO_OUTPUT"}' }
    $writer.WriteLine($out)
  } catch {
    $msg = [string]$_.Exception.Message
    $escaped = $msg.Replace('\', '\\').Replace('"', '\"').Replace("`r", ' ').Replace("`n", ' ')
    $writer.WriteLine('{"ok":false,"error":"DAEMON_ACTION_FAILED: ' + $escaped + '"}')
  }
}
