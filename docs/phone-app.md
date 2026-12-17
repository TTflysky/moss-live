# 手机 App 参考（moss-live Android / WebView）

## 定位
手机是 MOSS-Live-1.1 的实时语音前端：听、说、声纹识别、手机无障碍工具、电脑模式委托、用户监控画面与急停。通话由 Android 原生前台服务承载（WebSocket / WebRTC 音频），界面在 WebView，进程被杀或后台也能保持通话（前台服务类型补齐）。

## 主要功能
- **实时对话**：`wss://api.mosi.cn/v1/realtime?model=moss-live-1.1`；支持边说边听、插话打断、`response.cancel`、`response.create`、上下文追加（`session.thinking.append` 等）。
- **声纹**：本地 3D-Speaker CAM++ 中文 ONNX（192 维，fbank 80 维），阈值门控只回应我的声音；模型文件不进 Git（`android/assets/voiceprint/campplus_zh.onnx`）。
- **手机无障碍工具**：`window.MLS.accessibilityStatus()`、`phone_ui_snapshot`、`phone_tap`、`phone_click_text`、`phone_type_text`、`phone_scroll`、`phone_back`、`phone_home`、`phone_flow`、`phone_open_app`、`phone_open_and_click`、`listApps`；由 `PhoneAccessibilityService.java` 读节点树/手势点击/向上导航。
- **电脑模式**：`activeTools()` 在 pc 模式下只暴露 `ask_dsh_agent` + `switch_device` + `get_current_time`；由 `maybeAutoSwitchFromUserText` 按“手机/电脑”关键词切换设备。
- **用户监控**：顶栏「电脑画面」(`btn-monitor`) 打开全屏监控浮层；竖屏自动旋转横屏电脑图 90°、横屏正向；`/monitor.jpg` 只给用户看，不进入 MOSS 模型。
- **急停**：顶栏红色「急停」(`btn-stop-agent`) 调电脑 `/agent/stop`；`maybeStopFromUserText` 识别停止/取消/别点/暂停等词并直接调用；1200ms 限流；toast 提示。
- **设置**：内置工具开关、设备模式（auto/phone/pc）、电脑 MCP 地址/Token、实时画面参数、输出音量/语速、长期记忆、权限中心、MOSS 账户与充值入口。

## 无障碍重绑（保留 GKD）
```powershell
$adb = 'D:\android-sdk\platform-tools\adb.exe'
$gkd = 'li.songe.gkd/com.google.android.accessibility.selecttospeak.SelectToSpeakService'
& $adb shell "settings put secure accessibility_enabled 0"
& $adb shell "settings put secure enabled_accessibility_services '$gkd'"
Start-Sleep -Milliseconds 800
& $adb shell "settings put secure enabled_accessibility_services '$gkd`:com.mosslive.app/com.mosslive.app.PhoneAccessibilityService'"
& $adb shell "settings put secure accessibility_enabled 1"
```
随后在 WebView 里确认 `window.MLS.accessibilityStatus()` 返回 `{"ready":true,"configured":true}`（APK 重装/强行停止后通常要重绑；可循环重试几次）。

## 构建与安装
```powershell
cd D:\DSH软件\moss-live
powershell -ExecutionPolicy Bypass -File .\android\build-apk.ps1
powershell -ExecutionPolicy Bypass -File .\android\install-apk.ps1
```
- 依赖：JDK 17、Android SDK（build-tools 35、platform android-34）、`android/moss.json`（本机密钥，模板见 `moss.example.json`）。
- 构建脚本：复制源码到 staging → javac → d8 → 打包资源 → zipalign + 签名 → verify；产物 `dist/moss-live-v1.0.0.apk`（约 31.6 MB，本地产物不进 Git）。
- 大文件不进 Git：`android/assets/voiceprint/campplus_zh.onnx`（约 27 MB）、`android/libs/arm64-v8a/libonnxruntime.so`（约 17 MB）；从备份或发布附件补入。
- 签名 keystore 不进 Git；安装脚本会自动处理华为安装器的“继续安装”弹窗。

## 调试（WebView CDP）
```powershell
adb shell am start -n com.mosslive.app/.MainActivity
$pidx = (adb shell "pidof com.mosslive.app").Trim()
adb forward tcp:9222 localabstract:webview_devtools_remote_$pidx
# 连接 http://127.0.0.1:9222/json 的 page WebSocket，Runtime.evaluate 调 window.MLS / 点击按钮
adb forward --remove tcp:9222
```
常用：`document.getElementById('btn-start').click()`、`window.MLS.send(JSON.stringify({action:'response.create',...}))`、`window.MLS.accessibilityStatus()`、`document.getElementById('stream').innerText`。

## 已知坑
- 实时环境人声会打断 MOSS 的 `response.create` 任务；自动化测试时先用静音按钮 `btn-mute` 静音麦克风，再用 `response.create` 注入指令。
- MOSS 实时模型偶尔第一句只口头答应不调用工具；需要明确说“请实际调用 ask_dsh_agent 工具”，或在演示时等它调用。
- 手机 ADB `settings put system user_rotation` 在华为 Mate 60 Pro 上不一定能强制系统旋转；方向逻辑用 DevTools 视口覆盖补测。
- APK 重装后需重绑无障碍并保留 GKD；测试结束挂断电话、让 App 回到 idle，避免占用麦克风。
