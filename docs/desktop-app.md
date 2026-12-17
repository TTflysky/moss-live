# PC 安装版：MOSS 驾驶舱（Windows）

> **使用许可提示（必读）**：本软件源代码可见、非商业用途可直接使用；**任何商业使用（销售、收费服务、SaaS、企业内部生产经营、商业项目交付、捆绑分发等）必须事先获得作者 @tang-changxu 的明确书面许可**。下载、提 PR、安装、运行、复制、修改、非商业分发无需单独申请；请保留版权声明、LICENSE 与 THIRD_PARTY_NOTICES。详见仓库根目录 [LICENSE](../LICENSE) 与 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。提交商用申请、未回复或已读不构成商用授权。

`MOSS-Cockpit-Setup.exe` 是给已获作者授权的用户的 Windows 一键安装包：安装后桌面出现 **MOSS 驾驶舱** 图标，双击即可启动电脑端 Agent 并直接打开 PC 驾驶舱窗口，不需要手动开命令行。

## 1. 下载与安装

- Gitee Releases：<https://gitee.com/tang-changxu/moss-live/releases/tag/v1.0.0>，下载 `MOSS-Cockpit-Setup.exe`（约 24.5 MB）
- 可选：`MOSS-Cockpit-Portable.zip`（便携版，解压后直接运行 `MossCockpit.exe`）

安装步骤：

1. 双击 `MOSS-Cockpit-Setup.exe`，在 7-Zip 自解压窗口点确定；
2. 自动复制到 `%LOCALAPPDATA%\Programs\MossCockpit`（当前用户安装，无需管理员权限）；
3. 自动在**桌面**和**开始菜单**创建带 MOSS 图标的快捷方式 **MOSS 驾驶舱**；
4. 若检测到本机已安装 DSH 桌面端（存在 `%USERPROFILE%\.dsh\profiles\sdk`），自动生成/更新专用 `moss-dsh-sdk` profile（MCP 指向安装目录里的 `mcp-bridge.mjs`，使用安装包内置的 Node 运行时）；
5. 安装完成后可选“立即启动”。

安装包已内置 **Node.js 24 运行时**（`runtime\node.exe`），目标电脑**不需要单独安装 Node.js 或 Python**（模型跟随解析器已改为纯 Node，利用 Node 24 内置 zstd）。

运行前唯一需要的前置条件：

- **已安装并登录 DSH 桌面端**，且 DSH 本地模型网关可用（本机为 magpie：`http://127.0.0.1:3425/v1`）；
- 推荐安装 Microsoft Edge 或 Google Chrome（用于独立应用窗口展示驾驶舱；没有时回退默认浏览器）。

## 2. 首次启动配置

首次双击桌面「MOSS 驾驶舱」会弹出配置窗口：

| 字段 | 说明 |
| --- | --- |
| 访问 Token | 手机与电脑通信的本地密钥，至少 8 位；可点「重新生成」；手机设置页要填同一个值 |
| 端口 | 默认 `8788`（如被占用可改，手机端 MCP 地址端口也要同步） |
| DSH 启动命令 | `dsh.cmd` 或可执行文件完整路径；默认尝试 `D:\DSH客户端\resources\runtime\cli\bin\dsh.cmd`，可点「浏览…」选择 |
| DSH profile | 默认 `moss-dsh-sdk`（安装器会尝试初始化） |
| 模型策略 | **跟随当前 DSH 桌面会话模型**（默认，推荐）：自动读取当前桌面会话的 provider/model/推理强度，不再默认消耗 M4；或 **单独配置**：自己填 SDK 网关 Provider、模型 ID、推理强度 |
| 工作区目录 | 默认 `%USERPROFILE%\MossWorkspace`，自动创建；DSH 任务的工作目录 |

保存后：

- 后台启动 `runtime\node.exe app\desktop\moss-pc-agent.mjs`（不弹黑窗）；
- 等待 `/health` 正常后，用 Edge/Chrome `--app` 模式打开 `http://127.0.0.1:<端口>/cockpit?token=<Token>`；
- 右下角系统托盘出现 MOSS 绿色圆环图标，关闭驾驶舱窗口不会停掉 Agent；双击托盘图标可重新打开驾驶舱。

托盘右键菜单：

- 打开驾驶舱
- 重新配置 Token / 模型（保存后自动重启电脑端）
- 打开日志目录
- 退出 MOSS 驾驶舱（停止电脑端）——会终止内置 Agent 及其 DSH 会话进程

## 3. 配置位置与日志

| 内容 | 路径 |
| --- | --- |
| 应用配置 | `%LOCALAPPDATA%\Programs\MossCockpit\app\desktop\config.json` |
| 启动器日志 | `%LOCALAPPDATA%\MossCockpit\logs\launcher.log` |
| 电脑端 Agent 日志 | `%LOCALAPPDATA%\MossCockpit\logs\agent.log` |
| 安装日志 | `%LOCALAPPDATA%\MossCockpit\install.log` |
| Edge 应用窗口数据 | `%LOCALAPPDATA%\MossCockpit\edge-profile` |

## 4. 手机端配置（配套 APK）

1. 安装 `moss-live-v1.0.0.apk`（Release 附件，Android 12 实测；首次会引导权限/无障碍绑定）；
2. 打开手机 App → 设置 → 电脑 MCP：
   - 地址：`http://<电脑局域网IP>:8788/mcp`（端口跟随电脑端配置；例如 `http://192.168.0.200:8788/mcp`）
   - Token：与 PC 首次配置里填写的 Token 完全一致
   - 开启电脑 MCP / 设备模式选“自动”或“电脑”
3. 手机与电脑连接同一个 Wi-Fi/局域网；Windows 防火墙首次放行 Node 的 8788 端口（专用网络）。
4. 说“打开电脑上的画图，画一只小猫保存到桌面”等指令；手机右上角「电脑画面」是全屏实时监控（竖屏自动旋转 90°，横屏恢复正常，只给用户看）；红色「急停」随时终止电脑任务。

## 5. 模型配置说明

- **跟随（默认）**：扫描 `%USERPROFILE%\.dsh\sessions` 中最近更新的交互式 DSH 桌面会话日志，读取其最后使用的 provider/model/reasoningEffort；SDK 通过本地 `magpie` 网关按 `wb2api/cn:deepseek-v4.1-flash` 形式调用。桌面端切换模型后，下一次任务自动生效。
  - 跟随需要 DSH 桌面端有打开的会话。若解析不到（例如对方只用过 CLI 没有桌面会话），会回退到单独配置里保存的模型（默认 `wb2api/cn:deepseek-v4.1-flash`）。
  - 支持的模型 ID 由本机 DSH 网关配置决定；可在 `%USERPROFILE%\.dsh\settings.yaml` 查看模型列表。
- **单独配置**：在配置窗口或驾驶舱「模型策略 → 单独配置」中填 SDK 网关 Provider（默认 `magpie`）、模型 ID、推理强度（off/minimal/low/medium/high/xhigh/max）。保存/应用后重置空闲会话，下一次任务使用新模型。
- 本版本默认不使用 `raccoon/sn-minimax-m4`，避免 M4 费用。

## 6. 卸载

- 运行 `%LOCALAPPDATA%\Programs\MossCockpit\uninstall.ps1`（或 `powershell -ExecutionPolicy Bypass -File "uninstall.ps1"`）；会停止应用与内置 Agent、删除桌面/开始菜单快捷方式及安装目录；日志目录保留。
- 安装目录里的 `uninstall.ps1` 已随安装包复制。

## 7. 常见问题

| 现象 | 处理 |
| --- | --- |
| 首次启动提示电脑端 Agent 没有在端口启动 | 打开 `%LOCALAPPDATA%\MossCockpit\logs\agent.log`；检查 DSH 路径是否正确、端口是否被占用、工作区目录权限；也可在托盘「重新配置」里调整 |
| DSH profile 初始化未成功 | 确认已安装 DSH 桌面端并至少运行过一次；手动执行安装目录下 `app\desktop\setup-dsh-sdk-profile.ps1 -MossPcDir "<安装目录>\app\desktop" -NodePath "<安装目录>\runtime\node.exe"` |
| 手机连接不上电脑 | 检查手机 MCP 地址是否为电脑局域网 IP（不是 127.0.0.1）、Token 是否一致、Windows 防火墙是否放行 8788 端口、两台设备是否同一局域网 |
| 模型没有跟随桌面会话 | 确认 DSH 桌面端打开着一个会话；或在驾驶舱切到「单独配置」并填好模型 ID/推理强度 |
| 驾驶舱窗口关掉后还想打开 | 双击右下角托盘 MOSS 图标，或再次双击桌面「MOSS 驾驶舱」快捷方式 |
| 想退出后台 Agent | 托盘右键 → 退出 MOSS 驾驶舱（停止电脑端） |

## 8. 从源码构建安装包

```powershell
cd D:\DSH软件\moss-live
powershell -ExecutionPolicy Bypass -File .\packaging\build-pc-app.ps1
```

输出到 `publish/`：

- `MOSS-Cockpit-Setup.exe`：7-Zip GUI SFX 自解压安装器
- `MOSS-Cockpit-Portable.zip`：免安装便携包
- `MossCockpit/`：安装包内容暂存目录
- `payload.7z`、`sfx-config.txt`、`MOSS-Cockpit-Setup.sha256.txt`

依赖：Windows 自带 .NET Framework `csc.exe`、7-Zip（`C:\Program Files\7-Zip`）、当前 Node 24（作为内置运行时复制）。安装器脚本 `packaging/install.ps1` 负责按用户安装、创建快捷方式、初始化 DSH profile；`packaging/uninstall.ps1` 负责卸载。

安全说明：仓库不包含 MOSS API Key、DSH Token 或签名 keystore；安装后 Token 由首次配置随机生成并保存在本机配置文件中，手机端填写同一个 Token。
