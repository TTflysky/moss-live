> **当前开发资料已整理到仓库根 docs/**（architecture / quickstart / api / desktop-tools / testing / changelog）。本文件保留为电脑端历史参考；最新模型跟随、常驻 SDK 会话与 PC 驾驶舱请以 docs 为准。

# moss-pc-agent（电脑端 MCP 服务）

让 moss-live 手机端把电脑操作当作客户端工具调用。

## 启动

```bat
cd D:\DSH软件\moss-live\desktop
node moss-pc-agent.mjs
```

或双击 `start-pc-agent.bat`。默认监听 `0.0.0.0:8788`，手机和电脑需在同一局域网。

启动后会打印手机应填写的地址，例如：

```
http://192.168.0.200:8788/mcp
```

## 配置 `config.json`

```json
{
  "host": "0.0.0.0",
  "port": 8788,
  "token": "moss-local-change-me",
  "workspace": "D:\\DSH软件\\moss-pc-workspace",
  "allowShell": false
}
```

- `token`：手机设置里填相同的访问令牌；建议改成自己的值。
- `workspace`：`pc_read_file` / `pc_write_file` 相对路径的根目录。
- `allowShell`：默认 `false`。改成 `true` 后才会向模型暴露 `pc_run_command`（PowerShell 执行），风险较高，按需开启。
- `ffmpegPath`：默认 `D:\\ffmpeg\\bin\\ffmpeg.exe`，实时桌面视频用。

## 常驻 Helper 与延迟

`moss-pc-agent.mjs` 启动时会拉起常驻的 `ui-daemon.ps1`（一个长期运行的 `powershell.exe -STA` 进程），通过 stdin/stdout 逐行 JSON 执行 `ui-tools.ps1` 的全部动作；UIAutomation/WinForms/System.Drawing 程序集和 Win32 P/Invoke 类型只加载一次，不再每个动作冷启动 PowerShell。Agent 内部把同一时刻的请求排队串行发送，Helper 退出会自动重启，Agent 退出时关闭。

2026-12-17 实测（同一台 1920×1080 电脑，本机 HTTP 到 `/mcp` 的端到端耗时）：

| 调用 | 耗时 |
| --- | --- |
| Helper 冷启动（含首次 `screeninfo`） | 约 340ms |
| `pc_mouse_move`（原地移动） | 约 5ms（5 次 4.4–6.8ms） |
| `pc_ui_snapshot` | 约 48ms 平均（2 次约 24–37ms，首次约 126ms） |
| `pc_screenshot`（只返回画面尺寸/坐标基准） | 约 2ms |
| `pc_list_windows` | 约 179ms 平均（旧版每次冷启动 PowerShell 约 561ms） |
| Helper 真实 JPEG 屏幕截图（1280×720） | 约 59–68ms（首次 109ms） |

键盘动作走同一个常驻 Helper 的 `type` / `key` 路径，不再承担 PowerShell 冷启动；本次没有向当前活跃窗口发送测试按键。`/health` 返回 `helper:"persistent"` 表示常驻进程已就绪。

## 手机端设置

moss-live 设置 →「电脑 MCP」→ 勾选启用（可选「把电脑桌面作为实时画面推给 MOSS」）→ 填 `http://电脑IP:8788/mcp` 和 token → 点「测试连接」→「保存并应用」。连接成功后自动把 14 个工具加入 `session.tools`（`allowShell=true` 再增加 `pc_run_command`）：

| 工具 | 作用 |
| --- | --- |
| `pc_list_windows` | 列出当前有可见窗口的程序 |
| `pc_ui_snapshot` | 读取活动窗口的 UI 自动化控件树（类型/名称/AutomationId/坐标） |
| `pc_click_control` | 按名称或 AutomationId 点击标准控件，支持 invoke/select/toggle 或坐标点击 |
| `pc_screenshot` | 返回当前桌面视频画面的像素尺寸和坐标基准（不返回图片） |
| `pc_flow` | dsh-skydive fork 的通用 Windows 固定计划执行器：一次调用执行多步并返回每步回执与最终 UI 快照 |
| `pc_mouse_move` | 按桌面视频画面像素坐标移动鼠标 |
| `pc_mouse_click` | 按画面坐标左键/右键/中键点击，`count:2` 支持双击 |
| `pc_mouse_drag` | 按住左键从 (x1,y1) 拖到 (x2,y2) |
| `pc_scroll` | 在画面坐标处滚动滚轮（正上负下） |
| `pc_type_text` | 向当前焦点输入文本（剪贴板粘贴，支持中文） |
| `pc_press_key` | 发送 SendKeys 按键（ENTER、^s、%{F4} 等） |
| `pc_open_app` | 打开程序、文件、文件夹或网址 |
| `pc_read_file` | 读取文本文件 |
| `pc_write_file` | 写入文本文件（自动创建父目录） |
| `pc_run_command` | 仅 `allowShell=true` 时出现 |

## dsh-skydive fork 与 `pc_flow`

- 本地 fork 位于 `desktop/skydive-pc/`，来源是已安装的 `dsh-skydive@0.2.0`；原安装包未被修改。fork 新增 `src/win-flow.mjs`，复用上游 `commands.js` 的闭环命令语法，把底层从会崩的 DSH Windows CUA 换成本项目的常驻 Helper。
- `moss-pc-agent.mjs` 导入并暴露 `pc_flow` 工具；流程引擎里没有硬编码任何应用名、窗口标题、路径或文件名，全部由每次调用的计划参数提供。
- plan 每行一步：fork 扩展 `window <窗口标题片段>`、`open <目标路径/URL> [| 启动参数]`、`focus [<窗口标题>]`；上游命令支持 `find <控件名>`、`invoke <元素序号/ID>`、`click <元素ID 或 0..999整屏坐标> [double|right]`、`type <文字>`、`paste <文字>`、`key <组合键>`（如 `ctrl+s`、`alt+f4`）、`wait <毫秒>`、`expect <界面文字>`、`scroll up|down <行数>`、`activate`、`show`、`done`、`refresh`。
- 执行策略：失败即停，返回每步 `{line, op, ok, error?}` 回执和最终窗口 `ui` 快照；`find` 先按控件名/AutomationId 定位，失败退回控件中心坐标点击；`type`/`key` 前自动聚焦目标窗口；`expect` 最多轮询 5 秒。
- 2026-12-17 实测（本机 MCP → 常驻 Helper）：
  - 临时记事本文件：`open notepad.exe | <temp.txt>` → `window` → `type hello moss pc flow` → `key ctrl+s` → `expect hello moss pc flow` → `done`，8 步 3.29 秒全部成功，磁盘文件内容正确读回，最终快照含输入文本；随后 `key alt+f4` 关窗成功。
  - `find 文件` 命中 `MenuItem[name="文件", id="File"]`，`key esc` 与 `key alt+f4` 均成功。
- 上游中依赖 AX 特定语义、当前未移植的命令（如 `replace-lines`、`drag`、`hold`、`set`、`select`）会明确返回 `UNSUPPORTED_IN_WIN_FLOW:<op>` 并停止，不会静默跳过。

## 实时桌面视频

手机在通话中会从 `GET /video?maxSide=960&fps=8&bitrate=800` 拉取桌面视频：电脑端用 ffmpeg 的 `gdigrab` + `libvpx` 输出 VP8 IVF 帧，Node 拆帧后以 `[4字节长度][1字节关键帧][VP8帧]` 推给手机；手机原生以 tagged-v1 `0x06` 屏幕帧转发给 MOSS 当前会话。MOSS-Live-1.1 不支持静态图片输入，所以桌面画面走实时视频流，模型看到的画面像素就是鼠标工具的坐标空间。

- ffmpeg 路径在 `config.json` 的 `ffmpegPath`，默认 `D:\ffmpeg\bin\ffmpeg.exe`；需要带 `libvpx` 编码器。
- 手机设置里的 `videoMaxLongSide`（默认 960）决定视频长边；1920×1080 屏幕会推 960×540，鼠标工具会自动按比例映射回 1920×1080 真实屏幕坐标。输出画面叠加 10×10 网格（每格约 96×54 像素）帮助模型估计坐标；模型提示中要求标准控件优先用 `pc_ui_snapshot + pc_click_control`，坐标鼠标用于桌面图标、任务栏、网页和自绘界面。
- 视频开启后，模型先看屏幕再调用鼠标工具；`pc_screenshot` 只返回画面尺寸/坐标系，不再发图片。
- 手机端「操作对象」支持自动/手机/电脑：打开手机屏幕共享会自动切到手机工具并停掉电脑视频；关闭后自动恢复电脑视频与工具集。

## 协议

`POST /mcp` 接收 MCP 风格的 JSON-RPC 2.0：`initialize`、`tools/list`、`tools/call`，返回 JSON（非 SSE）。鉴权用 `Authorization: Bearer <token>`，已加 CORS 支持给 WebView 调用。

## 已知边界

- 工具结果是文本（控件树/状态/路径），不把截图像素回传给模型；视觉理解仍走 MOSS-Live 的视频输入，或在文字 UI 树足够时直接操作。
- `SendKeys` 操作当前焦点窗口，执行前先用 `pc_ui_snapshot` 确认目标控件；涉及删除、付款、发送消息等高风险操作建议用户在电脑端确认。
- 同一时间只用一个手机端设置页连接；`allowShell=true` 时 PowerShell 以当前用户权限执行。

## AgentBridge / 最终 MOSS 架构

- `moss-pc-agent` 现在有两个 MCP 路径：`/mcp` 只给 MOSS，工具只有 `ask_dsh_agent`；`/agent-mcp` 给 DSH Agent 的 stdio MCP 包装器，暴露完整 15 个 `pc_*` 工具。
- `mcp-bridge.mjs`：stdio MCP ↔ `/agent-mcp` 的转发器。
- `setup-dsh-profile.ps1`：从现有 DSH `headless` profile 复制模型配置生成 `moss-dsh`，追加 `mcp-moss-pc` 客户端。
- `config.json` 的 `dsh` 段配置 DSH CLI 路径、profile、cwd、超时和审批策略；代码中无应用名/路径特调。
- `GET /monitor.jpg`：只给用户监控面板的 1280×720 JPEG 截帧；与 MOSS 模型工具链分离。
