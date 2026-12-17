# 架构

## 1. 总览

```text
用户语音 / 手机 UI
   │ MOSS-Live-1.1 实时会话（WebRTC/WS）
   ▼
手机 App（WebView UI + 原生前台通话服务）
   │ 工具调用：只有 ask_dsh_agent(+ switch_device / get_current_time)
   ▼  POST /mcp (JSON-RPC)
moss-pc-agent.mjs  （电脑端 AgentBridge，默认监听 0.0.0.0:8788）
   │ ask_dsh_agent → dsh-sdk-bridge.mjs → 常驻 sessionId
   ▼  DSH SDK stdio JSON-RPC（initialize / session/query / session.event）
DSH 运行时（--profile moss-dsh-sdk，常驻进程）
   │ stdio MCP client（mcp-bridge.mjs）
   ▼  POST /agent-mcp
moss-pc-agent 的电脑工具（15 个 GUI 工具）
   ▼
PowerShell 常驻 Helper（ui-daemon.ps1 + ui-tools.ps1） + skydive-pc win-flow.mjs
   ▼
Windows 桌面（画图、浏览器、微信、资源管理器等）
```

用户监控：手机「电脑画面」/ PC 驾驶舱实时画面读取 `GET /monitor.jpg`，只给用户看，不进入 MOSS 模型，也不作为 DSH 操作依据；DSH 自己通过 `pc_screenshot` 获取图像。

## 2. 为什么从 headless 改成常驻 SDK 会话

旧实现每次 `ask_dsh_agent` 都启动新的 `dsh --profile moss-dsh --json`，等价于一次性临时子代理：上下文清零、每次重新理解工具、模型使用的是 headless profile 默认值。实测画猫虽然能画出，但保存路径绕路、总耗时接近/超过超时。

当前实现 `desktop/dsh-sdk-bridge.mjs`：

- 只启动一个常驻 `dsh --profile moss-dsh-sdk` SDK 进程；
- 首次任务时创建 `moss-voice-<id>` 会话，之后所有 `session/query` 复用该 `sessionId`；DSH 会记得上一轮窗口列表、对话上下文；
- 实时收集 `session.event`（模型思考、工具调用、工具结果、assistant 回复）与 `session.status`；
- `ask` 在会话 `running → idle` 后返回最后一条 assistant 文本作为 `reply`；
- 超时或急停会终止当前回合；超时会重置进程，下一次任务重新启动；
- 空闲时收到「停止」不会杀掉会话进程，只有运行中的回合才急停。

## 3. 模型策略（跟随当前会话 / 单独配置）

`config.json → dsh.modelMode`：

- `"follow"`（默认）：调用纯 Node 的 `read-dsh-current-model.mjs`（利用 Node 24 内置 zstd，逐帧解码 DSH 追加的多帧 `.jsonl.zstd`），扫描 `~/.dsh/sessions` 中最近更新的交互式 DSH 桌面会话日志（排除 `moss-voice-*` 与 `moss-pc-workspace`），从最后的 `header.config` / `route` 读取 provider、model、reasoningEffort。当前本机实测解析结果：`wb2api / cn:deepseek-v4.1-flash / high`。SDK 通过本地 `magpie` 网关调用，所以模型 ID 映射为 `wb2api/cn:deepseek-v4.1-flash`，provider 为 `magpie`。安装版使用内置 `runtime\node.exe`，不需要 Python。
- `"custom"`：忽略桌面会话，使用 `config.json` 的 `provider`、`model`、`reasoningEffort`。可在 PC 驾驶舱「模型策略 → 单独配置」修改并立即应用（重置当前空闲会话，下次任务生效）。
- follow 模式下解析失败会回退到 `config.json` 的 `model`（默认 `wb2api/cn:deepseek-v4.1-flash`），不会回退到 M4。

## 4. 急停设计

`POST /agent/stop` → `dshSession.stop()`：

1. 仅当存在运行中回合时生效；把当前 `ask_dsh_agent` Promise 立即 resolve 为 `{ok:false,error:"DSH_STOPPED",stopped:true}`；
2. 同步 `taskkill /pid <SDK cmd pid> /t /f`，杀掉 SDK 进程树（包含 MCP 桥与正在执行的电脑工具调用）；先杀树再清状态，避免 cmd 先死让 DSH 成为孤儿；
3. `pc_flow` 每一步开始前检查 `pcFlowAbort`，后续计划步骤不再执行；
4. 手机红色急停按钮不经过 MOSS；手机语音停止词在转写事件到达时也走同一接口；PC 驾驶舱顶部/急停按钮同理；
5. 下一次 `ask_dsh_agent` 自动拉起新的常驻会话。

## 5. 视觉反馈与桌面路径

- `/agent-mcp` 的 `pc_screenshot` 返回 MCP `content: [text(meta), image(jpeg base64)]`，1920×1080，Helper 的 `ImageMax=1920`；`lastScreenMeta` 同步为 1920×1080，鼠标坐标与屏幕像素一致。`monitor.jpg` 仍使用默认 1280 长边，避免监控流量过大。
- `ask_dsh_agent` 在任务文本前附加通用环境提示：当前用户桌面路径（`os.homedir()/Desktop`，可用 `dsh.desktopPath` 覆盖），保存对话框可直接在文件名框填完整路径。
- DSH 的 `moss-pc-agent` profile 禁用了 `tool-pwsh`、`tool-fs`、`tool-fs-search`、`tool-jobs`、`tool-web`，确保画图/操作任务通过真实 GUI 工具完成。

## 6. PC 驾驶舱

- 入口：`GET /cockpit?token=...`（`/console` 同步返回同一页面）；`open-cockpit.cmd` 自动打开默认浏览器窗口。
- 风格：直接沿用手机端 `design/tokens.css` 的深色语音台变量（深绿黑底、石灰荧光主色、琥珀次色、圆角/阴影/字体）。
- 数据：驾驶舱每 550ms 轮询 `/console/state`，实时画面用 Image 预加载 `/monitor.jpg`；模型信息在页面加载和点击「应用模型设置」时读取 `/config/model`，不在每次轮询里跑 Python。
- 功能：会话状态、当前模型、当前任务/耗时/最近回复、实时画面刷新、分类事件轨迹、模型跟随/单独配置、连接信息、一键急停。

## 7. 手机端关键状态

- 电脑模式只暴露 `ask_dsh_agent`（另有 `switch_device`、`get_current_time`）；手机模式才暴露手机工具。
- 手机电脑画面监控：全屏 `100dvh`，竖屏时横屏电脑图自动 `rotate(90deg)`，横屏恢复正向；跟随 `resize/orientationchange/screen.orientation.change`。
- 无障碍服务 `PhoneAccessibilityService` 保留 GKD；APK 重装后需重新绑定；PC 电脑工具不依赖手机无障碍。
- 本机最新 APK：`dist/moss-live-v1.0.0.apk`（本地构建产物，不进 Git）。
