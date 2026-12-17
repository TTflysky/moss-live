# moss-live · MOSS 实时语音 × DSH 电脑驾驶舱

基于 **MOSS-Live-1.1** 的手机实时语音助手，加上一个由电脑端常驻 **DSH Agent 会话**执行任务的 AgentBridge。手机负责听、说、监控；PC 驾驶舱负责看全过程、切换模型、一键急停。

> 使用前请先阅读 [许可与使用授权](#许可与使用授权使用前必读)：**下载、提 PR、安装、运行、复制、修改、非商业分发直接允许；商业使用必须事先获得作者明确书面许可。**

```
手机 MOSS-Live（语音 / 画面 / 急停）
        │ ask_dsh_agent
        ▼
moss-pc-agent（电脑端 AgentBridge，:8788）
        ▼ 常驻 SDK 会话（固定 sessionId，不是每次头启动子代理）
DSH Agent（moss-dsh-sdk profile）
        ▼ stdio MCP
moss-pc-agent /agent-mcp（15 个电脑 GUI 工具）
        ▼
Windows 桌面：常驻 Helper + skydive-pc 流程引擎
```

## 许可与使用授权（使用前必读）

**本仓库是“源代码可见、非商业自由使用”的作品，不是 OSI 开源许可证。** 非商业用途可直接使用；**任何商业使用必须事先获得作者 @tang-changxu 明确的书面许可**。

- **直接允许（无需单独申请）**：下载、浏览、Fork/克隆、提交 Issue/PR；安装、运行、复制、修改、编译；分发本作品或修改版本，用于个人学习、研究、测试、非营利或非商业用途。分发时须保留版权声明、LICENSE 和 THIRD_PARTY_NOTICES，并说明修改；不得使用作者/项目名义作官方背书。
- **必须事先获得作者书面许可**：任何直接或间接商业使用，包括销售、收费许可、付费服务/部署/技术支持、SaaS 托管、广告或获客变现、企业内部生产经营使用、商业项目交付、随商业产品捆绑分发等。
- **商用申请方式**：在 Gitee 仓库 <https://gitee.com/tang-changxu/moss-live> 提交 Issue 或站内私信作者 **@tang-changxu**，说明申请人/单位、用途、部署范围、使用期限、收费或商业模式。**只有收到作者明确书面同意（邮件/私信/授权书等可留存形式）后，方可在授权范围内商业使用；仅提交申请、未回复或已读不构成商用许可。**
- 完整条款见 [LICENSE](LICENSE)；第三方组件（dsh-skydive fork、Node.js、7-Zip、ONNX Runtime、声纹模型等）仍归各原权利人并按原条款执行，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 快速入口

| 内容 | 位置 |
| --- | --- |
| **Windows 安装版下载与使用（推荐给普通用户）** | [docs/desktop-app.md](docs/desktop-app.md) |
| 一页看懂当前架构 | [docs/architecture.md](docs/architecture.md) |
| 安装 APK、启动电脑端、打开驾驶舱 | [docs/quickstart.md](docs/quickstart.md) |
| 模型跟随 / 单独配置 | [docs/quickstart.md#模型策略](docs/quickstart.md#模型策略) |
| HTTP / MCP / 急停 / 驾驶舱 API | [docs/api.md](docs/api.md) |
| 电脑工具与 dsh-skydive fork | [docs/desktop-tools.md](docs/desktop-tools.md) |
| 真机冒烟与验证记录 | [docs/testing.md](docs/testing.md) |
| 本次变更日志 | [docs/changelog.md](docs/changelog.md) |
| 给 dsh-skydive 上游的 PR 建议 | [docs/pr-dsh-skydive.md](docs/pr-dsh-skydive.md) |
| 手机 APK 功能、设置与原生开发参考 | [docs/phone-app.md](docs/phone-app.md) |

## 核心特性

- **常驻 DSH 会话**：`dsh-sdk-bridge.mjs` 启动一次 DSH SDK 运行时，后续所有 MOSS 任务复用同一个 `sessionId` 与上下文；急停只终止当前回合并释放鼠标，空闲时不会误杀会话。
- **模型跟随当前 DSH 桌面会话**：默认 `dsh.modelMode = "follow"`，从当前桌面 DSH 会话日志读取 provider/model/reasoningEffort（当前实测为 `wb2api / cn:deepseek-v4.1-flash / high`），不再默认消耗 `raccoon/sn-minimax-m4`。也支持在驾驶舱里切换“单独配置”。
- **PC 驾驶舱**：`/cockpit`（`/console` 同步保留）采用手机端同款深绿黑底 + 石灰荧光主色 + 琥珀次色的设计变量；包含会话状态、当前模型、当前任务与耗时、实时电脑画面、事件轨迹、模型策略、连接信息和急停按钮。
- **视觉反馈**：DSH 的 `pc_screenshot` 返回 1920×1080 JPEG 的 MCP image content，模型能真正看见自己操作的窗口；鼠标坐标与图片一致。
- **手机端**：APK 已包含语音通话、声纹、手机无障碍工具、电脑模式（仅暴露 `ask_dsh_agent`）、实时画面监控（全屏、跟随手机方向旋转）、语音/按钮急停。

## 一键安装（普通用户）

1. 在 Gitee Releases 下载 **`MOSS-Cockpit-Setup.exe`**（约 24.5 MB，自带 Node 运行时，无需 Python/Node）：<https://gitee.com/tang-changxu/moss-live/releases/tag/v1.0.0>；
2. 双击安装 → 自动在桌面创建 **MOSS 驾驶舱** 图标并尝试初始化 DSH profile；
3. 双击桌面图标 → 首次配置 Token / DSH 启动命令 / 模型策略 → 自动后台启动 Agent 并用应用窗口打开驾驶舱；
4. 手机安装 APK（Release 附件），设置页电脑 MCP 填 `http://<电脑局域网IP>:8788/mcp` + 同一 Token；
5. 详细配置、托盘菜单、模型跟随/单独配置、防火墙与卸载说明见 [docs/desktop-app.md](docs/desktop-app.md)。

## 从源码启动（开发调试）

```powershell
# 1) 电脑端 Agent
cd D:\DSH软件\moss-live\desktop
node moss-pc-agent.mjs

# 2) 打开 PC 驾驶舱（浏览器独立窗口）
.\open-cockpit.cmd

# 3) 手机安装最新 APK
cd D:\DSH软件\moss-live
powershell -ExecutionPolicy Bypass -File .\android\install-apk.ps1
```

重新打 Windows 安装包：`powershell -ExecutionPolicy Bypass -File .\packaging\build-pc-app.ps1`（产物在 `publish/`，不提交 Git，发布到 Release 附件）。首次配置 DSH profile 或新环境部署请读 [docs/quickstart.md](docs/quickstart.md)。

## 目录

| 路径 | 说明 |
| --- | --- |
| `js/` `css/` `design/` `index.html` | 手机 WebView 前端与设计变量 |
| `android/` | Android 原生壳（WebView + 前台通话服务 + 无障碍） |
| `server/` | 本机 PWA 调试代理 |
| `desktop/` | PC AgentBridge、SDK 会话、Helper、skydive-pc fork、驾驶舱、脚本 |
| `docs/` | 当前维护的开发资料 |
| `dist/` | 本地构建 APK（不提交 Git） |

> 安全提示：`android/moss.json`、`server/config.json`、`desktop/config.json` 保存本机密钥或配置，已在 `.gitignore` 排除；仓库内提供 `*.example.json` 模板。Gitee 仓库设为私有。
