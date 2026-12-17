# 验证与冒烟记录

所有时间均为 2026-12-17（Asia/Shanghai），设备 HUAWEI ALN-AL00（Mate 60 Pro / Android 12，序列号尾号 0177）、Windows 主机同一台。

## 1. 急停

| 场景 | 结果 |
| --- | --- |
| PC 直接 `POST /agent/stop`（启动 DSH 任务约 2.2s 后） | 返回 `{"ok":true,"stopped":true}`；等待中的 `ask_dsh_agent` 返回 `DSH_STOPPED`；无残留 DSH Agent/MCP 桥进程；鼠标坐标两次采样一致 |
| 手机未装急停前（旧 API） | 能复现“抢鼠标无法停”：旧 headless 实现没有停止接口；已修复为 `/agent/stop` + 同步 taskkill 进程树 |
| 手机急停按钮（CDP 点击 `btn-stop-agent`，DSH 任务运行中） | toast “已发送急停：电脑上的 DSH 操作正在终止”；任务返回 `DSH_STOPPED`；无残留进程 |
| 空闲时急停 | `stopped:false`（常驻 SDK 会话保留；不会因为误说停止丢掉上下文） |
| `pc_flow` 中途停止 | 每步开始前检查 `shouldStop`，抛出 `STOPPED_BY_USER` |

## 2. 常驻 SDK 会话

- 重启 PC Agent 后 `GET /health`：`tools:15`、`mossTools:["ask_dsh_agent"]`、`helper:"persistent"`、`flow:"skydive-pc"`、`dsh:true`。
- 第一次 `ask_dsh_agent` 列窗口约 6.98s；紧接着第二次询问“刚才列出的窗口里有没有画图？”约 2.9s，`sameSession:true`，回答正确引用上一轮窗口列表（说明上下文真实复用）。
- SDK 会话日志示例：`[moss-pc] ask...`；DSH `session.event` 被存入 `/console/state.log`。

## 3. 视觉截图（pc_screenshot）

- 给 `/agent-mcp` 的 `pc_screenshot` 返回 MCP image content 后，调用一次 `ask_dsh_agent("先调用 pc_screenshot 查看当前电脑屏幕，然后告诉我最前面的窗口…")`，15.1s 回复并准确描述：DeepSeekRuntime 窗口、标题“Moss-Live 开发与电脑操控集成”、左侧工作区、右侧设计台图片标签等。
- 图像 1920×1080 JPEG，`lastScreenMeta` 与屏幕坐标 1:1。

## 4. 画猫存桌面冒烟（常驻会话 + 视觉版，M4 模型）

此前使用 `raccoon/sn-minimax-m4` 在常驻 SDK 会话上完成完整端到端：

1. 手机 MOSS（真实 App，`response.create` 注入指令，静音麦克风避免人声打断）→ MOSS 首次只口头答应，追加明确“实际调用 ask_dsh_agent”后调用工具；
2. DSH 调用画图（mspaint），用黑色画笔逐步手绘：圆头、三角耳朵、眼睛、鼻子、嘴、胡须、身体、两条腿、上翘尾巴；
3. `Ctrl+Shift+S` 另存为 PNG，文件名框直接填 `C:\Users\Administrator\Desktop\moss-cat.png`；
4. 文件实测：**PNG 800×600，11,695 字节**，保存时间 13:09:37；桌面出现小猫图案；DSH 回传保存成功，MOSS 回话“画好了”；
5. 截图（1280×720 监控帧）可见画图标题栏 `moss-cat.png - 画图` 与完整小猫图案。
6. 说明：该轮测试使用 `sn-minimax-m4`（当时为了成功率）；之后用户反馈 M4 费用高，默认已改为跟随当前 DSH 桌面会话模型 `wb2api/cn:deepseek-v4.1-flash`。**新默认模型下复跑完整画猫冒烟尚未重测**；普通任务已实测 7.1s 回复成功。

## 5. 模型跟随 / 单独配置

| 检查 | 结果 |
| --- | --- |
| `node desktop/read-dsh-current-model.mjs` | `{"ok":true,"provider":"wb2api","model":"cn:deepseek-v4.1-flash","reasoningEffort":"high","sessionId":"session-191ec94f-..."}` |
| `GET /config/model` | `resolved.mode:"follow"`、`source:"follow"`、`sdkProvider:"magpie"`、`sdkModel:"wb2api/cn:deepseek-v4.1-flash"`、`effort:"high"` |
| `ask_dsh_agent("只回复六个字：模型跟随正常")` | 7.1s，`ok:true`，reply `"模型跟随正常"`；状态记录 `modelSource:"follow"`、`upstreamModel:"cn:deepseek-v4.1-flash"`、`effort:"high"`，未使用 M4 |
| `POST /config/model` custom | 返回 `mode:"custom"`、`source:"custom"`、`model:"wb2api/cn:deepseek-v4.1-flash"`、`effort:"medium"` |
| 切回 `{"modelMode":"follow"}` | 返回 `mode:"follow"`、`source:"follow"`，重新解析到桌面当前 `wb2api / cn:deepseek-v4.1-flash / high` |

## 6. PC 驾驶舱

- `GET /cockpit?token=...`、`/cockpit.css`、`/cockpit.js` 均 200；使用 Edge headless 1440×1050 截图验收：深绿黑底 + 石灰荧光主色 + 琥珀色点缀；页面含侧栏导航、4 个概览卡、实时画面、事件轨迹、当前任务/最近回复、模型策略、连接信息、急停。
- `/console` 同步返回同一驾驶舱页；`/console/state` 返回模型/状态/事件日志/agent 信息。
- 模型策略卡片实测显示：`cn:deepseek-v4.1-flash` + `wb2api` 标签，meta 为 `follow · 推理强度 high · 当前桌面会话 session-191ec94f-2… · SDK 路由 magpie/wb2api/cn:deepseek-v4.1-flash`。

## 7. 手机监控全屏 + 方向跟随（APK 13:17:29）

| 方向 | 视口/结果 |
| --- | --- |
| 手机竖屏实测 | inner 457×938；modal/card 457×938 全屏；view 457×848；img natural 1280×720 → style `812×457 + rotate(90deg)`，旋转后约 457×812，几乎铺满竖屏 |
| 横屏（DevTools 视口覆盖 900×420；手机 ADB 强制横屏在此华为未生效） | modal/card 900×420；view 900×330；img `587×330, transform:none` 正向适配 |
| 恢复竖屏 | 重新 `rotate(90deg)`、尺寸自动重算 |

## 8. 手机端状态

- 最新 APK 安装：13:17:29（含全屏监控 + 自动旋转）。
- 无障碍 `window.MLS.accessibilityStatus()`：`ready:true, configured:true`（保留 GKD）；测试通话结束 App 回到 idle。
- 按钮：`btn-stop-agent`、`btn-monitor` 均存在。
- 测试后快速核对：电脑端健康、桌面 `moss-cat.png` 存在（11,695 字节，用户中途删除后已手动还原）。
