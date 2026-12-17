param(
  [string]$ProfileName = 'moss-dsh',
  [string]$SourceProfile = 'headless',
  [string]$MossPcDir = $PSScriptRoot
)

# Create a dedicated DSH profile for the MOSS AgentBridge from an existing
# headless profile: keep the user's model/provider settings, add the stdio MCP
# client for moss-pc-agent, and restrict the agent to computer-use tools.
$ErrorActionPreference = 'Stop'
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$profilesRoot = Join-Path $dshHome 'profiles'
$src = Join-Path $profilesRoot $SourceProfile
$dst = Join-Path $profilesRoot $ProfileName
if (-not (Test-Path -LiteralPath (Join-Path $src 'cordis.patch.yml'))) {
  throw "Source DSH profile not found: $src"
}
$bridge = (Resolve-Path -LiteralPath (Join-Path $MossPcDir 'mcp-bridge.mjs')).Path
$nodePath = (Get-Command node -ErrorAction Stop).Source
New-Item -ItemType Directory -Force -Path $dst | Out-Null
Copy-Item (Join-Path $src 'cordis.patch.yml') (Join-Path $dst 'cordis.patch.yml') -Force
Copy-Item (Join-Path $src 'cordis.yml') (Join-Path $dst 'cordis.yml') -Force -ErrorAction SilentlyContinue
Copy-Item (Join-Path $src 'pnpm-workspace.yaml') (Join-Path $dst 'pnpm-workspace.yaml') -Force -ErrorAction SilentlyContinue
$pkgPath = Join-Path $src 'package.json'
if (Test-Path -LiteralPath $pkgPath) {
  $pkgText = Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8
  $pkgText = $pkgText -replace '"name"\s*:\s*"[^"]*"', ('"name": "dsh-profile-' + $ProfileName + '"')
  [System.IO.File]::WriteAllText((Join-Path $dst 'package.json'), $pkgText, (New-Object System.Text.UTF8Encoding($false)))
}
$escapedNode = $nodePath.Replace("'", "''")
$escapedBridge = $bridge.Replace("'", "''")
$block = @"

# === MOSS-Live AgentBridge: DSH Agent -> moss-pc-agent tools ===
- insert:
    - id: mcp-moss-pc
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: moss_pc
        transport: stdio
        command: '$escapedNode'
        args:
          - '$escapedBridge'

# === MOSS AgentBridge: computer-use only (avoid shell/fs/web shortcuts) ===
- id: tool-pwsh
  disabled: true
- id: tool-fs
  disabled: true
- id: tool-fs-search
  disabled: true
- id: tool-jobs
  disabled: true
- id: tool-web
  disabled: true
"@
$patchPath = Join-Path $dst 'cordis.patch.yml'
$existing = Get-Content -LiteralPath $patchPath -Raw -Encoding UTF8
if ($existing -notmatch 'id:\s*mcp-moss-pc') {
  Add-Content -LiteralPath $patchPath -Value $block -Encoding UTF8
}
Write-Output "DSH profile ready: $dst"
Write-Output "MCP bridge: $bridge"
Write-Output "Runtime: $nodePath"
