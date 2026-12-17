# 电脑工具与流程引擎

## 1. DSH 可用的 `/agent-mcp` 工具（15 个）

| 工具 | 作用 |
| --- | --- |
| `pc_list_windows` | 列出可见窗口标题/进程 |
| `pc_ui_snapshot` | UIA 快照：当前窗口或指定 `windowTitle` 的元素与窗口坐标 |
| `pc_click_control` | 按控件 `name` / `automationId` / `index` 点击 |
| `pc_screenshot` | **返回 MCP 图像**（1920×1080 JPEG）+ 画面尺寸；DSH 视觉反馈来源 |
| `pc_list_apps` | 开始菜单应用列表 |
| `pc_open_app` | 打开应用/路径/URL（支持中文显示名，如“画图”“微信”） |
| `pc_flow` | skydive-pc 多步流程（`open/window/focus/find/invoke/click/type/paste/key/wait/expect/scroll/done` 等） |
| `pc_mouse_move` / `pc_mouse_click` / `pc_mouse_drag` / `pc_scroll` | 鼠标操作 |
| `pc_type_text` / `pc_press_key` | 文本粘贴 / 按键组合（如 `ctrl+s`、`alt+f4`） |
| `pc_read_file` / `pc_write_file` | 工作区文件读写（仅在 profile 允许时；当前 `moss-dsh-sdk` 关闭了通用 fs/pwsh 工具，但 MCP 这两个工具仍在工具表中） |

> 说明：当前 `moss-dsh-sdk` 在 profile 里禁用了 `tool-pwsh/tool-fs/tool-fs-search/tool-jobs/tool-web`，防止 DSH 绕开 GUI 用脚本直接生成结果；`ask_dsh_agent` 的 `moss-pc-agent` 仍以 MCP 工具执行真实鼠标键盘。

## 2. 坐标约定

- `pc_screenshot` 图像 1920×1080，与主屏像素一一对应；`lastScreenMeta` 随截图更新，鼠标工具坐标即屏幕像素。
- `/monitor.jpg` 默认长边 1280（供手机/驾驶舱用户监控），不更新 `lastScreenMeta`，与 DSH 自己的坐标基准分开。
- `pc_flow` 的 `click X Y` 是整屏千分比（0..999）；`pc_mouse_*` 使用像素坐标。

## 3. 截图与视觉（本次新增）

- `ui-tools.ps1` 新增 `[int]$ImageMax = 1280` 参数；`ui-daemon.ps1` 将 JSON `imageMax` 映射到 `ImageMax`。
- `runPowerShellFile(PS1,{Action:'screenshot',ImageMax:1920},8000)` 生成 1920 宽 JPEG；Helper 在 `screenshot` 分支用 `$ImageMax` 限制在 320..3840。
- `/agent-mcp` 中 `pc_screenshot` 直接由 agent 处理：读取 helper 结果 → 设置 `lastScreenMeta` → 返回 text+image 两个 MCP content。
- 实测：DSH 调用后准确说出当前窗口 DeepSeekRuntime、会话标题、左侧栏、设计台内容，说明视觉链路有效。

## 4. 中文应用打开与 UWP

- `pc_open_app({target:'画图'})` 通过 `Get-StartApps` 解析显示名；`mspaint` 作为 exe 直接启动。
- `ui-tools.ps1` 必须保持 UTF-8 BOM（中文正则依赖），`ui-daemon.ps1` 常驻 PowerShell STA 逐行 JSON。
- 若出现两个 `mspaint` 进程（含空标题后台窗口），DSH 视觉截图可辅助判断当前前台窗口；测试前建议先清理 `mspaint.exe`。

## 5. skydive-pc fork

`desktop/skydive-pc/` 为 dsh-skydive 0.2.0 fork（包名 `dsh-skydive-pc`，`0.2.0-fork.1`）：

- 原版 `dsh-skydive` 依赖 DSH Windows CUA 读取无障碍树；本机 `dsh-cua-windows.exe` 在记事本/画图实测会崩（`NATIVE_EXITED` / `NATIVE_IO EOF`）。
- fork 用 `win-flow.mjs` 绕过：通过 `moss-pc-agent` 的常驻 Helper（PowerShell UIA + Win32 mouse_event）执行 `pc_flow` 步骤。
- 支持 `open/window/focus/find/invoke/click/type/paste/key/wait/expect/scroll/activate/show/done/refresh` 与千分比/像素点击；`replace-lines/drag/hold/set/select` 返回 `UNSUPPORTED_IN_WIN_FLOW:<op>`。
- `execute(plan, initialWindow, shouldStop)` 每步开头检查停止回调，急停后抛出 `STOPPED_BY_USER`。
- 通用上游 Live View 可视化窗口规划见 [pr-dsh-skydive.md](pr-dsh-skydive.md)。

## 6. 已知边界

- 画图手绘是模型按截图逐步调用鼠标，步数多、耗时长；`dsh.timeoutMs` 默认 420s。复杂绘制表现受当前所选模型影响，本机实测 `sn-minimax-m4` 曾完成一只完整小猫，但费用高，默认已改为跟随桌面会话模型。
- 急停通过杀 SDK 进程树实现，当前会话的未保存内存上下文会丢失；空闲会话不受影响。
- DSH 模型若在对话里问用户问题，SDK bridge 会返回 cancelled，免得挂起；当前电脑任务不依赖交互问答。
