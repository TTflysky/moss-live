# 快速开始

## 1. 电脑环境

- Windows，Node.js 22+（本机 v24；源码开发用，安装版已内置 `runtime\node.exe`，模型跟随解析器为纯 Node 内置 zstd，无需 Python）
- Windows PowerShell 5.1（Helper 与 `dsh-skydive-pc` 脚本）
- 使用 DSH 复杂任务时需配置可用模型网关（本机为本地 magpie 网关 `http://127.0.0.1:3425/v1`）
- 手机与电脑同一局域网（本机示例 IP `192.168.0.200`）

## 2. 配置 DSH profile

仅使用本机直连时可跳过此节并设置 `dsh.enabled` 为 `false`。启用 DSH 时，需基于本机 `sdk` profile 生成专用 `moss-dsh-sdk` profile（追加 MCP 客户端、禁用终端/文件/网页工具）：

```powershell
cd D:\DSH软件\moss-live\desktop
powershell -ExecutionPolicy Bypass -File .\setup-dsh-sdk-profile.ps1
```

`setup-dsh-profile.ps1` 是早期 headless 版，保留兼容；当前默认使用 `moss-dsh-sdk`。

## 3. 配置 PC Agent

复制模板并填写自己的局域网/密钥：

```powershell
Copy-Item .\desktop\config.example.json .\desktop\config.json
```

关键字段（`desktop/config.json`）：

```json
{
  "host": "0.0.0.0",
  "port": 8788,
  "token": "改成自己的本地密钥",
  "workspace": "D:\\DSH软件\\moss-pc-workspace",
  "dsh": {
    "enabled": true,
    "command": "D:\\DSH客户端\\resources\\runtime\\cli\\bin\\dsh.cmd",
    "profile": "moss-dsh-sdk",
    "modelMode": "follow",
    "provider": "magpie",
    "model": "wb2api/cn:deepseek-v4.1-flash",
    "reasoningEffort": "high",
    "maxTokens": 8192,
    "cwd": "D:\\DSH软件\\moss-pc-workspace",
    "timeoutMs": 420000,
    "approvalPolicy": "never"
  }
}
```

- `modelMode: "voice"` 使用独立的语音快速模型设置。
- `modelMode: "follow"`：跟随当前 DSH 桌面会话的模型；`"custom"`：使用下面 `provider/model/reasoningEffort`，也可在驾驶舱直接切换。
- `model` 在 follow 模式下作为解析失败时的回退值，默认 `wb2api/cn:deepseek-v4.1-flash`，避免 M4 计费。
- `desktopPath` 可选，覆盖任务提示里的桌面目录（默认 `%USERPROFILE%\Desktop`）。

## 4. 启动

```powershell
# 启动电脑端（或使用 start-pc-agent.bat 后台常驻）
cd D:\DSH软件\moss-live\desktop
powershell -ExecutionPolicy Bypass -File .\build-worker.ps1
node moss-pc-agent.mjs

# 打开 PC 驾驶舱（默认浏览器独立窗口，可置顶）
.\open-cockpit.cmd
# 等价别名：.\open-console.cmd
```

浏览器打开 `http://127.0.0.1:8788/cockpit?token=<你的token>`。检查：

```powershell
Invoke-WebRequest http://127.0.0.1:8788/health
Invoke-WebRequest "http://127.0.0.1:8788/config/model?token=<你的token>"
```

`/config/model` 在 follow 模式返回示例：

```json
{"resolved":{"mode":"follow","source":"follow","sdkProvider":"magpie","sdkModel":"wb2api/cn:deepseek-v4.1-flash","effort":"high","upstreamProvider":"wb2api","upstreamModel":"cn:deepseek-v4.1-flash","followedSession":"session-..."}}
```

## 5. 模型策略

- **跟随当前会话（默认）**：在 DSH 桌面端切换当前会话模型后，在驾驶舱重新应用跟随策略以更新常驻会话。模型解析器扫描最新的交互式桌面会话（排除 `moss-voice-*` 与 `moss-pc-workspace`）。
- **语音快模**在独立栏位保存网关、模型和推理强度，默认 `low`。保存后预热 SDK。
- **单独配置**：驾驶舱「模型策略 → 单独配置」填写 SDK 网关 Provider（默认 `magpie`）、模型 ID（例如 `wb2api/cn:deepseek-v4.1-flash`）与推理强度，点击「应用模型设置」。应用时会终止空闲的常驻 SDK 进程，下一次任务按新配置拉起。也可直接 `POST /config/model`（见 [api.md](api.md)）。
- 当前本机实测：桌面会话用 `wb2api / cn:deepseek-v4.1-flash / high`；跟随模式下 SDK 实际以 `magpie / wb2api/cn:deepseek-v4.1-flash / high` 启动并回复成功。

## 6. 手机端

```powershell
cd D:\DSH软件\moss-live
powershell -ExecutionPolicy Bypass -File .\android\build-apk.ps1
powershell -ExecutionPolicy Bypass -File .\android\install-apk.ps1
```

- 安装后若手机无障碍被系统撤销，重新打开无障碍绑定（保留 GKD）；命令见 [phone-app.md](phone-app.md)。
- 手机设置页电脑 MCP 地址填 `http://<电脑局域网IP>:8788/mcp`，Token 与 `desktop/config.json` 一致；设备模式选“电脑”或“自动”。
- 手机端「电脑画面」：全屏监控，竖屏自动把横屏桌面旋转 90°，横屏恢复正常；仅用户可见。
- 急停：顶栏红色「急停」或说“停止 / 取消操作 / 别点了”等；PC 驾驶舱右上角「立即急停」同样可用。

手机电脑设置中有三个默认关闭的开关。启用本地执行后可说“打开记事本”“向下滚动”“暂停任务”。开启提前执行后，滚动和唯一匹配的应用启动在字幕稳定 450 毫秒时派发。开启实体键鼠接管后，原生服务检测到输入会停止当前任务。

在驾驶舱工作流面板点“学习应用”，切换到常用应用，再回来结束、审阅并命名。也可用“学习指令”合并多次直连操作。说“执行工作流开始上班”即可运行名为“开始上班”的流程。手机重新连接并加载名称后，也可直接说全名。

## 7. 构建注意

- APK 构建需要本机 `D:\android-sdk`（build-tools 35、platform android-34）、JDK 17，以及 `android/moss.json`（本地密钥）。
- 声纹模型 `android/assets/voiceprint/campplus_zh.onnx`、ORT 动态库 `android/libs/` 为大文件，不进 Git；构建前从备份/发布附件放入对应目录。
- `build-apk.ps1` 保留 UTF-8 BOM；Windows 批处理使用 CRLF。
