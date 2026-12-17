# API 参考（moss-pc-agent，默认 :8788）

鉴权：`Authorization: Bearer <token>` 或查询参数 `?token=<token>`（`desktop/config.json → token`）。诊断样式端点 `/cockpit.css`、`/cockpit.js` 静态资源不要求鉴权。

## MCP 端点

| 路径 | 调用方 | 工具集 |
| --- | --- | --- |
| `POST /mcp` | 手机 MOSS-Live | `MOSS_TOOLS`：`desktop_quick`、`desktop_apps`、`desktop_open`、`desktop_flow`、`ask_dsh_agent`（JSON-RPC：`initialize` / `tools/list` / `tools/call`） |
| `POST /agent-mcp` | DSH Agent（经 `mcp-bridge.mjs`） | `TOOLS`：15 个电脑 GUI 工具（`pc_*`），`allowShell` 时可多 `pc_run_command` |

`tools/call ask_dsh_agent`：

```json
{"name":"ask_dsh_agent","arguments":{"objective":"在电脑上打开画图，画一只小猫并保存到桌面"}}
```

`desktop_apps` 提供只读 Windows 应用索引查询。`desktop_open` 用于明确的单步启动，`desktop_flow` 用于步骤确定的流程。直连工具接受可选 `taskId`，返回服务端执行耗时和任务 ID。手机端 `clientElapsedMs` 包含网络往返和工具执行时间。`GET /telemetry?token=...` 返回最近 100 条不含任务正文的工具耗时记录及 P50/P95。记录保存在内存中，Agent 重启后清空。

返回 `content[0].text` 为 JSON 字符串：成功 `{ "ok": true, "reply": "...", "session_id": "moss-voice-...", "elapsed_ms": 12345 }`；失败 `{ "ok": false, "error": "DSH_STOPPED|DSH_TIMEOUT|DSH_AGENT_BUSY|DSH_INIT_FAILED...", ... }`。

`pc_screenshot`（仅 `/agent-mcp` 特殊处理）返回两个 MCP content：文本元数据 `{ok,image_width:1920,image_height:1080,screen_x,screen_y,screen_width,screen_height}` 与 `{type:"image", mimeType:"image/jpeg", data:"<base64>"}`。

## 异步任务与延迟

- `desktop_flow` 与 `ask_dsh_agent` 支持 `background: true`。收到 `accepted` 后用 `taskId` 查询执行结果。`desktop_flow` 可用 `workflow` 指定已保存的名称。
- `GET /tasks?id=...` 返回任务状态与原生服务状态。省略 ID 时返回当前或最近任务。内存保留最近 500 个任务的状态，另保留最近 16 条后台 DSH 回复供按 ID 查询。
- `POST /tasks` 使用 `action`。`start` 传入逐行 `plan` 和可选的 `takeover`。`pause / resume / stop` 需要任务 ID。等状态为 `paused` 后，`replace` 还需传当前 `revision` 和剩余 `plan` 或 DSH 的完整 `objective`。MCP 的 `desktop_flow` 支持相同控制及 `status` 查询。
- `GET /workflows` 读取草稿、记录状态与工作流，`?names=1` 只取名称。POST 用 `record / observe / finish / discard` 学习指令、学习应用、结束审阅或丢弃。`save` 传草稿 ID 和名称，`run / delete` 传工作流 ID。
- 手机对 `GET /clock` 采样三次，选最短往返校时。`params._meta.timing` 携带 `speechEnd / subtitle / intentAt / modelToolAt / dispatch / syncErrorMs`。`POST /telemetry` 用 `taskId` 回填迟到的语音事件、`clientReceived / clientElapsedMs / replyAudioAt / stopSent`。语音结束和回复音频时间取自客户端收到的服务事件。
- `GET /telemetry` 以毫秒汇总最近 100 条耗时、`speechToDispatch`、`speechToAction` 和 `stopToGate` 的样本量、P50 与 P95。`startedAt` 为 PC 受理时刻，`firstDispatchMs` 和 `firstActionMs` 分别为受理到首次派发和首次成功动作回执的耗时。`stoppedAt` 标记禁止后续派发，`finishedAt` 标记任务结束。提前执行可能产生负的语音相对耗时。无动作样本的分位数为 null。

## 急停与会话

### `POST /agent/stop`（兼容 `/stop-agent`）

停止本机任务或运行中的 DSH 回合，返回 `ok`、`stopped` 与可用的 `taskId`。立即停止后续派发，已开始的单次 Helper 操作需等其返回。空闲时调用保留常驻会话。

## 驾驶舱

| 方法与路径 | 说明 |
| --- | --- |
| `GET /cockpit?token=...` / `GET /console?token=...` | 同一驾驶舱 HTML 页面（手机端同款配色）；需鉴权 |
| `GET /cockpit.css`、`GET /cockpit.js` | 驾驶舱静态资源 |
| `GET /console/state?token=...` | 驾驶舱轮询状态：`status, task, sessionId, model, provider, modelMode, modelSource, followedSession, upstreamProvider, upstreamModel, reasoningEffort, startedAt, busy, log[≤80], lastText, agent{...}` |
| `GET /monitor.jpg?token=...` | 当前主屏 JPEG（1280 长边，只给用户监控，不进 MOSS 模型） |

### `GET /config/model?token=...`

返回当前保存的配置与实时解析结果：

```json
{
  "ok": true,
  "config": {"modelMode":"follow","provider":"magpie","model":"wb2api/cn:deepseek-v4.1-flash","reasoningEffort":"high"},
  "resolved": {"ok":true,"mode":"follow","source":"follow","sdkProvider":"magpie","sdkModel":"wb2api/cn:deepseek-v4.1-flash","effort":"high","upstreamProvider":"wb2api","upstreamModel":"cn:deepseek-v4.1-flash","followedSession":"session-..."}
}
```

### `POST /config/model?token=...`

请求体：

```json
{"modelMode":"follow"}
```

或单独配置：

```json
{"modelMode":"custom","provider":"magpie","model":"wb2api/cn:deepseek-v4.1-flash","reasoningEffort":"high"}
```

- `modelMode` 接受 `follow`、`custom`、`voice`。语音快模用与 custom 相同的入参，独立写入 `voiceProvider`、`voiceModel`、`voiceEffort`，默认推理强度 `low`。
- `reasoningEffort` 可选 `off | minimal | low | medium | high | xhigh | max`。
- 正在运行时返回 `DSH_BUSY`。成功后原子更新配置，重置空闲会话并预热，返回 `ok`、`resolved` 和 `config`。

## 其它## 其它

| 方法与路径 | 说明 |
| --- | --- |
| `GET /health` 或 `/` | `{ok,name,tools,mossTools,workspace,shell,helper,flow,dsh,dshBusy,dshProbe}` |
| `GET /apps?q=...&token=...` | 只读 Windows 应用索引查询，默认最多 40 条，`all=1` 获取全部匹配，缓存 5 分钟 |
| `GET /screen` | 主屏坐标信息 |
| `GET /video` 等旧端点 | 旧版桌面视频链路保留；当前 MOSS 模型不接收 PC 视频，仅用户监控用 `/monitor.jpg` |
| `POST /stop-agent` | 同 `/agent/stop` 别名 |

## DSH SDK JSON-RPC（内部）

`dsh --profile moss-dsh-sdk` stdio，一行一条 JSON：

- 请求 `initialize`：`{cwd, provider, model, reasoningEffort, maxTokens, approvalRequests:false}`
- 请求 `session/query`：`{sessionId, contentBlocks:[{type:"text",text}]}`
- 通知 `session.event`：`event.type` 包括 `assistant/message`、各类 `tool*`、`step/*`、`turn/*`、`user/message` 等
- 通知 `session.status`：`running` / `idle`；`idle` 后 bridge 用最后一条 assistant 文本作为 reply
