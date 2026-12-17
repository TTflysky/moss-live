# 装 APK 到已连接的手机，自动穿过华为的安装拦截。
# 华为会在 adb 安装时把流程接管给「应用市场安装引导」，那一页的按钮对 adb 点击无响应，
# 所以这里临时停用它，装完立刻恢复。
# 用法: powershell -ExecutionPolicy Bypass -File .\android\install-apk.ps1 [-Apk 路径]
param(
    [string]$Apk = ''
)
$ErrorActionPreference = 'Continue'

$adb = 'D:\android-sdk\platform-tools\adb.exe'
if (-not (Test-Path $adb)) { throw "找不到 adb: $adb" }
if (-not $Apk) {
    $Apk = Get-ChildItem (Join-Path $PSScriptRoot '..\dist\*.apk') |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $Apk -or -not (Test-Path $Apk)) { throw '找不到要安装的 APK' }

$devices = & $adb devices
if (-not ($devices | Where-Object { $_ -match '\sdevice$' })) { throw '没有已连接并授权的设备（adb devices 为空）' }

Write-Host "安装: $Apk"

# 1. 先推包，减少后续等待
& $adb push $Apk /data/local/tmp/mls.apk | Out-Null

# 2. 临时停用应用市场，让系统安装器直接接管
$market = 'com.huawei.appmarket'
$marketWasEnabled = (& $adb shell pm list packages -e $market) -match 'com.huawei.appmarket'
if ($marketWasEnabled) {
    & $adb shell pm disable-user --user 0 $market | Out-Null
    Start-Sleep -Seconds 1
}

try {
    # 3. 后台发起安装，前台循环点「继续安装」
    Start-Job -ScriptBlock {
        & $using:adb shell pm install -r -t /data/local/tmp/mls.apk 2>&1
    } | Out-Null

    $installed = $false
    for ($i = 1; $i -le 10; $i++) {
        Start-Sleep -Seconds 2
        & $adb shell uiautomator dump /sdcard/mls-ui.xml 2>&1 | Out-Null
        $xml = & $adb shell cat /sdcard/mls-ui.xml 2>&1
        $btn = [regex]::Match($xml, 'text="继续安装"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"')
        if ($btn.Success) {
            $cx = [int](([int]$btn.Groups[1].Value + [int]$btn.Groups[3].Value) / 2)
            $cy = [int](([int]$btn.Groups[2].Value + [int]$btn.Groups[4].Value) / 2)
            Write-Host "  第 $i 轮：点「继续安装」@ $cx,$cy"
            & $adb shell input tap $cx $cy
            continue
        }
        # 没有按钮了，看装好没
        $ver = & $adb shell dumpsys package com.mosslive.app 2>&1 | Select-String -Pattern 'lastUpdateTime'
        if ($ver) {
            $stamp = ($ver -split '=')[1].Trim()
            $age = ((Get-Date) - [datetime]::Parse($stamp)).TotalSeconds
            if ($age -lt 120) { $installed = $true; Write-Host "  安装完成：$stamp"; break }
        }
    }
    if (-not $installed) { Write-Warning '安装可能没有完成，请手动在手机上确认' }
} finally {
    if ($marketWasEnabled) {
        & $adb shell pm enable $market | Out-Null
        Write-Host '已恢复华为应用市场'
    }
    Get-Job | Where-Object { $_.State -eq 'Running' } | Stop-Job -ErrorAction SilentlyContinue
    Get-Job | Remove-Job -Force -ErrorAction SilentlyContinue
    & $adb shell rm -f /data/local/tmp/mls.apk 2>&1 | Out-Null
}

& $adb shell dumpsys package com.mosslive.app 2>&1 | Select-String -Pattern 'versionName|lastUpdateTime'
