# 电脑工具与流程引擎

## 1. 通用桌面执行与 Harness 工具

MOSS 的 `/mcp` 提供五个电脑工具入口。`desktop_quick` 对封闭白名单内的明确单步指令本机快速执行，不支持的语句会返回并需改走其他工具。`desktop_apps` 只读查询 Windows 应用索引，`desktop_open` 直接启动应用、文件或网址，`desktop_flow` 通过本机 skydive-pc 执行目标明确的多步流程，`ask_dsh_agent` 将需要界面探索和复杂规划的任务交给可选 DSH Harness。直连调用的 `taskId` 与耗时遥测不保存任务正文。`/agent-mcp` 为 DSH 及其他 MCP Harness 暴露电脑 GUI 工具。

## 2. DSH 可用的 `/agent-mcp` 工具（15 个）

| 工具 | 作用 |
| --- | --- |
| `pc_list_windows` | 列出可见窗口标题/进程 |
| `pc_ui_snapshot` | UIA 快照：当前窗口或指定 `windowTitle` 的元素与窗口坐标 |
| `pc_click_control` | 按控件 `name` / `automationId` / `index` 点击 |
| `pc_screenshot` | **返回 MCP 图像**（1920×1080 JPEG）+ 画面尺寸；DSH 视觉反馈来源 |
| `pc_list_apps` | 开始菜单应用列表 |
| `pc_open_app` | 打开应用/路径/URL（支持中文显示名，如“画图”“微信”） |
| `pc_flow` | skydive-pc 多步流程（`open/window/focus/ready/mark/find/invoke/click/type/paste/key/wait/expect/scroll/done` 等） |
| `pc_mouse_move` / `pc_mouse_click` / `pc_mouse_drag` / `pc_scroll` | 鼠标操作 |
| `pc_type_text` / `pc_press_key` | 文本粘贴 / 按键组合（如 `ctrl+s`、`alt+f4`） |
| `pc_read_file` / `pc_write_file` | 工作区文件读写（仅在 profile 允许时；当前 `moss-dsh-sdk` 关闭了通用 fs/pwsh 工具，但 MCP 这两个工具仍在工具表中） |

> 说明：当前 `moss-dsh-sdk` 在 profile 里禁用了 `tool-pwsh/tool-fs/tool-fs-search/tool-jobs/tool-web`，防止 DSH 绕开 GUI 用脚本直接生成结果；`ask_dsh_agent` 的 `moss-pc-agent` 仍以 MCP 工具执行真实鼠标键盘。

## 3. 坐标约定

- `pc_screenshot` 图像 1920×1080，与主屏像素一一对应；`lastScreenMeta` 随截图更新，鼠标工具坐标即屏幕像素。
- `/monitor.jpg` 默认长边 1280（供手机/驾驶舱用户监控），不更新 `lastScreenMeta`，与 DSH 自己的坐标基准分开。
- `pc_flow` 的 `click X Y` 是整屏千分比（0..999）；`pc_mouse_*` 使用像素坐标。

## 4. 截图与视觉

- `ui-tools.ps1` 新增 `[int]$ImageMax = 1280` 参数；`ui-daemon.ps1` 将 JSON `imageMax` 映射到 `ImageMax`。
- `runPowerShellFile(PS1,{Action:'screenshot',ImageMax:1920},8000)` 生成 1920 宽 JPEG；Helper 在 `screenshot` 分支用 `$ImageMax` 限制在 320..3840。
- `/agent-mcp` 中 `pc_screenshot` 直接由 agent 处理：读取 helper 结果 → 设置 `lastScreenMeta` → 返回 text+image 两个 MCP content。
- 实测：DSH 调用后准确说出当前窗口 DeepSeekRuntime、会话标题、左侧栏、设计台内容，说明视觉链路有效。

## 5. 中文应用打开与 UWP

- `pc_open_app({target:'画图'})` 通过 `Get-StartApps` 解析显示名；`mspaint` 作为 exe 直接启动。
- `ui-tools.ps1` 必须保持 UTF-8 BOM（中文正则依赖），`ui-daemon.ps1` 常驻 PowerShell STA 逐行 JSON。
- 若出现两个 `mspaint` 进程（含空标题后台窗口），DSH 视觉截图可辅助判断当前前台窗口；测试前建议先清理 `mspaint.exe`。

## 6. skydive-pc fork

`desktop/skydive-pc/` 为 dsh-skydive 0.2.0 fork（包名 `dsh-skydive-pc`，`0.2.0-fork.1`）：

- 原版 `dsh-skydive` 依赖 DSH Windows CUA 读取无障碍树；本机 `dsh-cua-windows.exe` 在记事本/画图实测会崩（`NATIVE_EXITED` / `NATIVE_IO EOF`）。
- fork 用 `win-flow.mjs` 绕过：通过 `moss-pc-agent` 的常驻 Helper（PowerShell UIA + Win32 mouse_event）执行 `pc_flow` 步骤。
- 支持 `open/window/focus/find/invoke/click/type/paste/key/wait/expect/scroll/activate/show/done/refresh` 与千分比/像素点击；`replace-lines/drag/hold/set/select` 返回 `UNSUPPORTED_IN_WIN_FLOW:<op>`。
- `execute(plan, initialWindow, shouldStop)` 每步开始和动作返回后检查停止回调。急停会等当前单次 Helper 动作返回，然后中止后续步骤与最终快照，并返回 `STOPPED_BY_USER`。等待和 `expect` 轮询可被及时取消。
- 通用上游 Live View 可视化窗口规划见 [pr-dsh-skydive.md](pr-dsh-skydive.md)。

## 7. 条件等待与工作流

- 启动后用 `ready 标题片段` 最多等待 8 秒。`expect 标签 = 1` 等待选中，`= 0` 等待取消选中，普通 `expect 文本` 检查控件名称、ID 或值。UIA 事件唤醒检查，间隔最长 250 毫秒，单次查询耗时另计。
- `mark X Y` 使用主屏 0–999 坐标，显示 2.5 秒的可穿透圆环。原生服务可检测双击 Esc 急停。手机启用实体键鼠接管后，本次操作检测到实体输入就停止派发。
- 暂停固定流程后可替换剩余步骤。暂停 DSH 会中止当前 SDK 回合，继续时按更新后的完整目标和已完成工具清单重新观察、规划。
- 驾驶舱的“学习指令”合并已成功的直连步骤，允许简单应用名、窗口和控件条件、导航键、滚动与等待。输入、粘贴、坐标、启动参数或失败任务会终止学习。“学习应用”在 5 分钟内按首次切换顺序记录唯一匹配的开始菜单应用，忽略无法识别的窗口。
- 审阅后命名保存至配置目录的 `workflows.json`，最多 50 个工作流，每个最多 32 步。回放时重新校验应用名，库文件损坏时进入只读模式。

## 8. DSH 运行时恢复与已知边界

- 画图手绘是模型按截图逐步调用鼠标，步数多、耗时长；`dsh.timeoutMs` 默认 420s。复杂绘制表现受当前所选模型影响，本机实测 `sn-minimax-m4` 曾完成一只完整小猫，但费用高，默认已改为跟随桌面会话模型。
- `ask_dsh_agent` 的急停会终止 SDK 进程树，因此当前会话未保存的内存上下文会丢失；空闲会话不受影响。`desktop_flow` 的急停会在当前单次 Helper 动作返回后停止后续步骤。
- 常驻 DSH 探针在 SDK 进程退出或初始化失败时按指数退避恢复运行时，不会重放失败任务。它不能监测或重启 Codex 会话和外部模型 API。
- DSH 模型若在对话里问用户问题，SDK bridge 会返回 cancelled，免得挂起；当前电脑任务不依赖交互问答。
