# 给 dsh-skydive 上游的 PR 范围建议（通用 CUA Live View）

目标：把本次 PC 驾驶舱里通用的“看 DSH 正在做什么”能力整理成 `dsh-skydive` 的新功能，不夹带 MOSS 专有逻辑，方便原作者接受。

## PR 应包含

1. **CUA Live View 数据源**：当 DSH Agent 调用 `cua_flow` 时，插件暴露当前运行快照：
   `runId / status / op(observe|apply|act|task) / target / plan 步骤 trace（line,op,ok,error）/ 最终 ui 快照 / 耗时`。
2. **界面**：在 DSH client 插件里注册一个可停靠的侧边面板或独立小窗：
   - 当前运行状态与 op；
   - 步骤 trace 实时滚动（成功/失败着色）；
   - 最近一帧目标窗口截图（可选；遵守本机权限，不发送到云端模型）；
   - 停止按钮（仅停止当前运行）；
   - 空闲态显示“等待 cua_flow 运行”。
3. **实现边界**：
   - 只依赖 DSH 插件宿主的 client slot / host API；不要引用 `moss-pc-agent`、`agent-mcp`、`todo` 等 MOSS 专有路径；
   - 不改动现有 `cua_flow` 的默认行为；Live View 是可选观察面；
   - 停止通过插件自身的 run cancel 机制实现，与 `moss-pc-agent` 的 `/agent/stop` 分离。
4. **测试**：原版 dsh-skydive 在标准桌面环境中用记事本/计算器完成一个简单 flow，同时确认无 Live View 订阅时零额外开销、有订阅时 trace 实时刷新、停止能结束后续步骤。

## 我们 fork 可以先行提供

- `desktop/skydive-pc/` 已有 fork 的 win-flow 与步骤 trace，可抽出“运行状态快照 + 事件广播”层；
- PC 驾驶舱的视觉语言（深色语音台、石灰荧光主色）只用于我们自己的 Console；上游面板建议使用 DSH 自身主题变量，避免硬编码 MOSS 配色；
- MOSS 常驻 SDK 会话、`ask_dsh_agent`、`/config/model` 等保留在 moss-live 仓库，不进入上游 PR。

## 可选后续

- 把 Live View 面板做成独立插件包（例如 `dsh-skydive-live-view`），插件依赖 dsh-skydive；先发 fork 版本，再按原作者意见是否合并进主包。
