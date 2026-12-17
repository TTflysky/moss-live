# API 参考（moss-pc-agent，默认 :8788）

鉴权：`Authorization: Bearer <token>` 或查询参数 `?token=<token>`（`desktop/config.json → token`）。诊断样式端点 `/cockpit.css`、`/cockpit.js` 静态资源不要求鉴权。

## MCP 端点

| 路径 | 调用方 | 工具集 |
| --- | --- | --- |
| `POST /mcp` | 手机 MOSS-Live | `MOSS_TOOLS`：仅 `ask_dsh_agent`（JSON-RPC：`initialize` / `tools/list` / `tools/call`） |
| `POST /agent-mcp` | DSH Agent（经 `mcp-bridge.mjs`） | `TOOLS`：15 个电脑 GUI 工具（`pc_*`），`allowShell` 时可多 `pc_run_command` |

`tools/call ask_dsh_agent`：

```json
{"name":"ask_dsh_agent","arguments":{"objective":"在电脑上打开画图，画一只小猫并保存到桌面"}}
```

返回 `content[0].text` 为 JSON 字符串：成功 `{ "ok": true, "reply": "...", "session_id": "moss-voice-...", "elapsed_ms": 12345 }`；失败 `{ "ok": false, "error": "DSH_STOPPED|DSH_TIMEOUT|DSH_AGENT_BUSY|DSH_INIT_FAILED...", ... }`。

`pc_screenshot`（仅 `/agent-mcp` 特殊处理）返回两个 MCP content：文本元数据 `{ok,image_width:1920,image_height:1080,screen_x,screen_y,screen_width,screen_height}` 与 `{type:"image", mimeType:"image/jpeg", data:"<base64>"}`。

## 急停与会话

### `POST /agent/stop`（兼容 `/stop-agent`）

终止当前运行中的 DSH 回合，返回 `{"ok":true,"stopped":true|false}`。仅有运行中回合时 `stopped:true`；空闲常驻会话保留。手机按钮/语音停止词、驾驶舱「立即急停」均调用它；不经过 MOSS 模型。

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

- `modelMode`：`follow` / `custom`（`fixed`、`manual` 视作 custom）。
- `reasoningEffort` 合法值：`off | minimal | low | medium | high | xhigh | max`。
- 写入 `config.json`，重置空闲常驻会话（`dshSession.reset()`），返回 `{ok:true, stopped:true, resolved:{...}, config:{...}}`；若正在运行，先结束当前会话进程。下次 `ask_dsh_agent` 按新配置拉起。

## 其它

| 方法与路径 | 说明 |
| --- | --- |
| `GET /health` 或 `/` | `{ok,name,tools,mossTools,workspace,shell,helper,flow,dsh,dshBusy}` |
| `GET /screen` | 主屏坐标信息 |
| `GET /video` 等旧端点 | 旧版桌面视频链路保留；当前 MOSS 模型不接收 PC 视频，仅用户监控用 `/monitor.jpg` |
| `POST /stop-agent` | 同 `/agent/stop` 别名 |

## DSH SDK JSON-RPC（内部）

`dsh --profile moss-dsh-sdk` stdio，一行一条 JSON：

- 请求 `initialize`：`{cwd, provider, model, reasoningEffort, maxTokens, approvalRequests:false}`
- 请求 `session/query`：`{sessionId, contentBlocks:[{type:"text",text}]}`
- 通知 `session.event`：`event.type` 包括 `assistant/message`、各类 `tool*`、`step/*`、`turn/*`、`user/message` 等
- 通知 `session.status`：`running` / `idle`；`idle` 后 bridge 用最后一条 assistant 文本作为 reply
