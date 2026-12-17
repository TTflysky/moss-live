# moss-live —— 一键构建 APK（纯 build-tools，不依赖 gradle）
# 用法: powershell -ExecutionPolicy Bypass -File .\android\build-apk.ps1 [-Install]
param(
    [switch]$Install
)
# javac / aapt2 / d8 会把提示写到 stderr，PowerShell 在 Stop 模式下会把它们当致命错误，
# 所以这里用 Continue，靠每次调用的 $LASTEXITCODE 显式判断。
$ErrorActionPreference = 'Continue'

$App    = Split-Path -Parent $PSScriptRoot          # D:\DSH软件\moss-live
$Src    = Join-Path $App 'android'
# aapt2 对含中文/空格的路径不稳，构建统一放到 ASCII staging
$Proj   = 'D:\mosslive-build'
$Sdk    = 'D:\android-sdk'
$Bt     = Join-Path $Sdk 'build-tools\35.0.0'
$AJar   = Join-Path $Sdk 'platforms\android-34\android.jar'
$Build  = Join-Path $Proj 'build'
$Www    = Join-Path $Proj 'assets\www'
$Dist   = Join-Path $App 'dist'
$Ks     = Join-Path $Src 'mosslive-debug.keystore'
$Adb    = Join-Path $Sdk 'platform-tools\adb.exe'
$OrtJar = Join-Path $Src 'libs\onnxruntime-classes.jar'
$OrtLib = Join-Path $Src 'libs\arm64-v8a'

foreach ($p in @($Sdk, $Bt, $AJar, $OrtJar, $OrtLib)) {
    if (-not (Test-Path $p)) { throw "缺少构建依赖: $p" }
}

Write-Host '[0/7] 同步源码到 staging...' -ForegroundColor Cyan
if (Test-Path $Proj) { Remove-Item $Proj -Recurse -Force }
New-Item -ItemType Directory -Path $Proj -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $Src 'AndroidManifest.xml') -Destination $Proj
Copy-Item -LiteralPath (Join-Path $Src 'moss.json') -Destination (Join-Path $Proj 'assets-moss.json') -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path (Join-Path $Proj 'assets') -Force | Out-Null
robocopy (Join-Path $Src 'res')  (Join-Path $Proj 'res')  /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw 'res 同步失败' }
robocopy (Join-Path $Src 'java') (Join-Path $Proj 'java') /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw 'java 同步失败' }
# 密钥不放进 www，避免被页面直接读到
Copy-Item -LiteralPath (Join-Path $Src 'moss.json') -Destination (Join-Path $Proj 'assets\moss.json') -Force
# 声纹模型放 assets/voiceprint，原生侧按同名读取
if (Test-Path (Join-Path $Src 'assets\voiceprint')) {
    robocopy (Join-Path $Src 'assets\voiceprint') (Join-Path $Proj 'assets\voiceprint') /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'voiceprint 模型同步失败' }
}
if (Test-Path (Join-Path $Src 'assets\vptest')) {
    robocopy (Join-Path $Src 'assets\vptest') (Join-Path $Proj 'assets\vptest') /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'vptest 资源同步失败' }
}

Write-Host '[1/7] 同步前端资源...' -ForegroundColor Cyan
New-Item -ItemType Directory -Path $Www -Force | Out-Null
foreach ($f in @('index.html', 'sw.js', 'manifest.webmanifest')) {
    Copy-Item -LiteralPath (Join-Path $App $f) -Destination $Www -Force
}
foreach ($d in @('css', 'design', 'js', 'icons')) {
    robocopy (Join-Path $App $d) (Join-Path $Www $d) /MIR /NFL /NDL /NJH /NJS /NP /XF 'moss-live.html' 'page-settings.json' | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "前端资源同步失败: $d" }
}
# 打包版不需要设计稿
Remove-Item (Join-Path $Www 'design\moss-live.html') -ErrorAction SilentlyContinue
Remove-Item (Join-Path $Www 'design\page-settings.json') -ErrorAction SilentlyContinue

New-Item -ItemType Directory -Path $Build -Force | Out-Null
New-Item -ItemType Directory -Path $Dist -Force | Out-Null

Write-Host '[2/7] aapt2 compile / link...' -ForegroundColor Cyan
& (Join-Path $Bt 'aapt2.exe') compile --dir (Join-Path $Proj 'res') -o (Join-Path $Build 'resources.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile 失败' }
# 资源不交给 aapt2 -A 打包：它在 Windows 上会把条目写成反斜杠路径，
# Android 的 AssetManager 只认正斜杠，装上去就是满屏 404。资源改在下面手动注入。
$emptyAssets = Join-Path $Build 'empty-assets'
New-Item -ItemType Directory -Path $emptyAssets -Force | Out-Null
& (Join-Path $Bt 'aapt2.exe') link -o (Join-Path $Build 'unsigned.apk') -I $AJar `
    --manifest (Join-Path $Proj 'AndroidManifest.xml') `
    -R (Join-Path $Build 'resources.zip') `
    -A $emptyAssets `
    --java (Join-Path $Build 'gen') --auto-add-overlay
if ($LASTEXITCODE -ne 0) { throw 'aapt2 link 失败' }

Write-Host '[3/7] javac...' -ForegroundColor Cyan
$javaRoot = Join-Path $Proj 'java\com\mosslive\app'
$sources = @(
    (Join-Path $Build 'gen\com\mosslive\app\R.java'),
    (Join-Path $javaRoot 'MainActivity.java'),
    (Join-Path $javaRoot 'ApkUpdateManager.java'),
    (Join-Path $javaRoot 'AssetServer.java'),
    (Join-Path $javaRoot 'WsConn.java'),
    (Join-Path $javaRoot 'SessionBus.java'),
    (Join-Path $javaRoot 'SessionService.java'),
    (Join-Path $javaRoot 'RealtimeSession.java'),
    (Join-Path $javaRoot 'Fbank.java'),
    (Join-Path $javaRoot 'VoiceprintModel.java'),
    (Join-Path $javaRoot 'VoiceprintStore.java'),
    (Join-Path $javaRoot 'VoiceprintFilter.java'),
    (Join-Path $javaRoot 'VoiceprintEnroller.java'),
    (Join-Path $javaRoot 'Vp8Encoder.java'),
    (Join-Path $javaRoot 'CameraStreamer.java'),
    (Join-Path $javaRoot 'ScreenStreamer.java'),
    (Join-Path $javaRoot 'SessionStore.java'),
    (Join-Path $javaRoot 'MemoryStore.java'),
    (Join-Path $javaRoot 'PhoneAccessibilityService.java')
)
$javacLog = Join-Path $Build 'javac.log'
& javac -source 8 -target 8 -encoding UTF-8 -nowarn -bootclasspath $AJar -cp $OrtJar -d (Join-Path $Build 'classes') $sources 2> $javacLog
if ($LASTEXITCODE -ne 0) {
    Get-Content $javacLog | Select-Object -First 40
    throw 'javac 失败'
}

Write-Host '[4/7] d8...' -ForegroundColor Cyan
# 直接把上百个 class 路径塞给 d8.bat 会触发 Windows 命令行长度上限，先打成 classes.jar 再 dex
$classesJar = Join-Path $Build 'classes.jar'
if (Test-Path $classesJar) { Remove-Item $classesJar -Force }
& jar cf $classesJar -C (Join-Path $Build 'classes') .
if ($LASTEXITCODE -ne 0) { throw 'classes.jar 打包失败' }
New-Item -ItemType Directory -Path (Join-Path $Build 'dex') -Force | Out-Null
& (Join-Path $Bt 'd8.bat') --release --lib $AJar --min-api 24 --output (Join-Path $Build 'dex') $classesJar $OrtJar
if ($LASTEXITCODE -ne 0) { throw 'd8 失败' }

Write-Host '[5/7] 注入 classes.dex 与 assets...' -ForegroundColor Cyan
Add-Type -AssemblyName System.IO.Compression.FileSystem
$apk = Join-Path $Build 'unsigned.apk'
$assetsRoot = Join-Path $Proj 'assets'
$zip = [System.IO.Compression.ZipFile]::Open($apk, 'Update')
try {
    $dex = Join-Path $Build 'dex\classes.dex'
    $entry = $zip.CreateEntry('classes.dex', [System.IO.Compression.CompressionLevel]::Optimal)
    $stream = $entry.Open()
    $bytes = [System.IO.File]::ReadAllBytes($dex)
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Dispose()

    # 路径一律转成正斜杠，否则 AssetManager 找不到
    Get-ChildItem -LiteralPath $assetsRoot -Recurse -File | ForEach-Object {
        $relative = $_.FullName.Substring($assetsRoot.Length + 1).Replace('\', '/')
        $entry = $zip.CreateEntry('assets/' + $relative, [System.IO.Compression.CompressionLevel]::Optimal)
        $output = $entry.Open()
        $input = [System.IO.File]::OpenRead($_.FullName)
        try { $input.CopyTo($output) } finally { $input.Dispose(); $output.Dispose() }
    }

    # ONNX Runtime 原生库（只带 arm64-v8a）
    foreach ($lib in @('libonnxruntime.so', 'libonnxruntime4j_jni.so')) {
        $srcLib = Join-Path $OrtLib $lib
        $entry = $zip.CreateEntry('lib/arm64-v8a/' + $lib, [System.IO.Compression.CompressionLevel]::Optimal)
        $output = $entry.Open()
        $input = [System.IO.File]::OpenRead($srcLib)
        try { $input.CopyTo($output) } finally { $input.Dispose(); $output.Dispose() }
    }
} finally {
    $zip.Dispose()
}

$check = [System.IO.Compression.ZipFile]::OpenRead($apk)
$backslashes = @($check.Entries | Where-Object { $_.FullName -match '\\' }).Count
$assetCount = @($check.Entries | Where-Object { $_.FullName.StartsWith('assets/') }).Count
$hasModel = @($check.Entries | Where-Object { $_.FullName -eq 'assets/voiceprint/campplus_zh.onnx' }).Count
$hasOrt = @($check.Entries | Where-Object { $_.FullName -eq 'lib/arm64-v8a/libonnxruntime.so' }).Count
$hasOrtJni = @($check.Entries | Where-Object { $_.FullName -eq 'lib/arm64-v8a/libonnxruntime4j_jni.so' }).Count
$check.Dispose()
Write-Host ("  资源条目 {0} 个，反斜杠路径 {1} 个，声纹模型 {2}，ORT库 {3}/{4}" -f $assetCount, $backslashes, $hasModel, $hasOrt, $hasOrtJni)
if ($backslashes -gt 0) { throw 'APK 里还有反斜杠路径，AssetManager 会找不到' }
if ($assetCount -lt 10) { throw "资源注入不完整：只有 $assetCount 个条目" }
if ($hasModel -ne 1) { throw '声纹模型没进 APK' }
if ($hasOrt -ne 1 -or $hasOrtJni -ne 1) { throw 'ONNX Runtime 原生库没进 APK' }

Write-Host '[6/7] zipalign + sign...' -ForegroundColor Cyan
& (Join-Path $Bt 'zipalign.exe') -f 4 $apk (Join-Path $Build 'aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'zipalign 失败' }

if (-not (Test-Path $Ks)) {
    Write-Host '  生成调试签名...' -ForegroundColor DarkGray
    & keytool -genkeypair -v -keystore $Ks -alias mosslive -keyalg RSA -keysize 2048 `
        -validity 10000 -storepass android -keypass android `
        -dname 'CN=moss-live, OU=local, O=local, L=local, S=local, C=CN' 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'keytool 失败' }
}

$versionName = ([xml](Get-Content -Raw -Encoding UTF8 (Join-Path $Src 'AndroidManifest.xml'))).manifest.versionName
$out = Join-Path $Dist ("moss-live-v{0}.apk" -f $versionName)
& (Join-Path $Bt 'apksigner.bat') sign --ks $Ks --ks-key-alias mosslive `
    --ks-pass pass:android --key-pass pass:android --out $out (Join-Path $Build 'aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'apksigner 失败' }

Write-Host '[7/7] verify...' -ForegroundColor Cyan
& (Join-Path $Bt 'apksigner.bat') verify $out
if ($LASTEXITCODE -ne 0) { throw '签名校验失败' }
$info = Get-Item -LiteralPath $out
Write-Host ("DONE  {0}  {1:N1} MB" -f $info.FullName, ($info.Length / 1MB)) -ForegroundColor Green

if ($Install) {
    Write-Host '安装到已连接设备...' -ForegroundColor Cyan
    & $Adb install -r $out
    if ($LASTEXITCODE -ne 0) { throw 'adb install 失败' }
    & $Adb shell am start -n com.mosslive.app/.MainActivity
}
