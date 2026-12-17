# 变更日志

## 2026-12-17

### 急停与进程管理
- 新增 `POST /agent/stop`（兼容 `/stop-agent`）；手机红色「急停」按钮、语音停止词、PC 驾驶舱均调用；不经过 MOSS 模型。
- 急停改为同步 `taskkill /PID <pid> /T /F` 杀整棵进程树，修复先 `child.kill()` 导致 DSH/MCP 桥成为孤儿继续抢鼠标的竞态。
- `pc_flow` 每步开始检查 `pcFlowAbort`；等待中的 `ask_dsh_agent` 立即返回 `DSH_STOPPED`。
- 空闲常驻会话不再被误杀（`stop()` 仅对运行中回合并返回 true；`reset()` 供切换模型强制重建）。

### 会话架构
- 从每次 `dsh headless --json` 临时进程改为 `dsh-sdk-bridge.mjs` 常驻 DSH SDK 会话（`moss-dsh-sdk` profile，固定 `sessionId` 连续对话、上下文保留、事件流可见）。
- 新增 `setup-dsh-sdk-profile.ps1`；`moss-dsh-sdk` 禁用 tool-pwsh/fs/fs-search/jobs/web，强制使用 GUI 工具。
- `ask_dsh_agent` 超时由 180s 提升到 420s（config），手机 `ask_dsh_agent` 工具等待 450s；手机 APK 已重编安装（多次，最新权限绑定后 13:17:29 版本含监控全屏旋转）。

### 模型
- 默认从 `raccoon/sn-minimax-m4` 改为 **跟随当前 DSH 桌面会话模型**：新增纯 Node 的 `read-dsh-current-model.mjs`（逐帧解码 DSH 多帧 `.jsonl.zstd`，无需 Python），从最新交互式会话日志读取 provider/model/reasoningEffort（本机实测 `wb2api / cn:deepseek-v4.1-flash / high`），SDK 以 `magpie / wb2api/cn:deepseek-v4.1-flash` 启动。
- 新增 `modelMode: follow | custom`、`GET/POST /config/model`，支持驾驶舱单独配置并应用（重建空闲会话）。
- 实测：跟随模式下 7.1s 回复“模型跟随正常”；custom/follow 切换接口往返正常。

### 视觉与桌面保存
- `/agent-mcp` 的 `pc_screenshot` 返回 MCP image content（1920×1080 JPEG）+ 元数据；`ui-tools.ps1` 支持 `ImageMax`、`ui-daemon.ps1` 映射 `imageMax`。
- DSH 可真正看见当前屏幕；实测准确描述窗口内容。
- 任务提示自动附带桌面路径，保存对话框可直接填完整路径，避免存进“图片”目录后再搬文件。

### 画猫冒烟
- 手机 MOSS → 常驻 DSH 会话 → 画图手绘小猫（头/耳/眼/鼻/嘴/胡须/身体/腿/尾）→ 另存桌面 `C:\Users\Administrator\Desktop\moss-cat.png`（800×600 PNG，11,695 字节，13:09:37）→ DSH 回报成功，MOSS 回话“画好了”。（该冒烟用 `sn-minimax-m4`，新默认模型尚未复跑完整画猫。）

### 可视化
- `/console` 升级为 MOSS · PC 驾驶舱；新增 `/cockpit`、`cockpit.html/css/js`、`open-console.mjs/cmd`（`open-cockpit.cmd` 别名）。
- 配色/风格与手机端一致（深绿黑底、石灰荧光主色、琥珀次色、圆角玻璃卡）；包含状态、当前模型、任务耗时、实时画面、事件轨迹过滤、模型策略、连接信息、急停。
- 手机端「电脑画面」全屏并跟随手机方向：竖屏横屏电脑画面自动旋转 90°，横屏恢复正常；监听 resize/orientationchange/screen.orientation。

### Windows 应用封装与发布
- 新增 `packaging/MossCockpit.cs`：.NET Framework WinForms 启动器/托盘应用（首次配置窗口、后台拉起内置 Node Agent、Edge/Chrome `--app` 驾驶舱窗口、托盘菜单、退出停止 Agent）。
- 新增 `packaging/install.ps1` / `uninstall.ps1` / `build-pc-app.ps1`：7-Zip GUI SFX 安装器，安装到 `%LOCALAPPDATA%\Programs\MossCockpit`，自动创建桌面/开始菜单「MOSS 驾驶舱」快捷方式、初始化 `moss-dsh-sdk` profile。
- 产物：`MOSS-Cockpit-Setup.exe`（约 24.5 MB）、`MOSS-Cockpit-Portable.zip`（约 33 MB），内置 Node 24，无需 Python/Node 环境；发布到 Gitee Release 附件。
- 模型解析器改为纯 Node `read-dsh-current-model.mjs`（逐帧解码多帧 zstd）；仓库源码 `SessionService.java` 默认内嵌 MOSS Key 已清空为空字符串（仅从被忽略的 `android/moss.json` 读取），公开仓库前重写干净历史。
- 安装版实测：桌面快捷方式存在、安装日志 `install complete`、启动器拉起 `runtime\node.exe` + 应用窗口、`/health` 与 `/cockpit` 200。

### 文档与仓库
- 根 README 重写为导航入口；新增 `docs/`：architecture / quickstart / api / desktop-tools / testing / changelog / pr-dsh-skydive / phone-app。
- 新增 `*.example.json` 模板与 `.gitignore`（排除密钥、keystore、模型权重/ORT、APK/dist）。Gitee 私有仓库 `tang-changxu/moss-live`。

## 2026-12-17（后续补充：许可）

- 新增根目录 [LICENSE](../LICENSE)：**非商业自由使用；商业使用须事先获得作者 @tang-changxu 明确的书面许可**。下载、提 PR/Issue、安装、运行、复制、修改、非商业分发均直接允许（保留版权声明、LICENSE、第三方声明并说明修改）；销售、收费服务、SaaS、企业内部生产经营、商业项目交付、捆绑分发等商业使用须先获书面授权；提交申请/未回复/已读不构成商用许可。
- 新增 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)：列明 dsh-skydive fork、DSH、MOSS 平台、Node.js、7-Zip、ONNX Runtime、CAM++ 声纹模型等第三方权利归属。
- README、docs 索引、PC 安装使用文档顶部增加许可提示；Gitee 仓库已由作者改为公开，Release v1.0.0 清理并重发为干净的 v1.0.1，包含最终 LICENSE/第三方声明及提示的新安装包。

## 已知待办
- 用默认跟随模型 `wb2api/cn:deepseek-v4.1-flash` 复跑完整画猫冒烟（此前该模型在画图界面探索较慢，未完成；链路本身已通过简单任务验证）。
- `dsH-skydive` 上游通用 Live View 面板 PR：见 [pr-dsh-skydive.md](pr-dsh-skydive.md)。
