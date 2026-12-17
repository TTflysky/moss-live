# 开发资料索引

> **使用前请先读根目录 [LICENSE](../LICENSE)：下载、提 PR、安装、运行、复制、修改、非商业分发直接允许；商业使用必须事先获得作者 @tang-changxu 明确书面许可。** 第三方组件见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。

本目录是 moss-live 当前维护的开发文档；手机 App 侧功能与构建参考见 [phone-app.md](phone-app.md)。

- [architecture.md](architecture.md)：MOSS 手机 → AgentBridge → 常驻 DSH SDK 会话 → 电脑 GUI 工具的完整链路与急停设计。
- [quickstart.md](quickstart.md)：环境准备、profile 生成、启动电脑端、打开驾驶舱、安装手机 APK、模型策略。
- [api.md](api.md)：PC Agent / 驾驶舱 / 模型配置 / MCP / 急停接口。
- [desktop-tools.md](desktop-tools.md)：15 个电脑工具、截图视觉反馈与坐标约定、skydive-pc 流程引擎、已知边界。
- [testing.md](testing.md)：真机冒烟与工程验证记录、复现步骤。
- [changelog.md](changelog.md)：2026-12-17 关键变更。
- [pr-dsh-skydive.md](pr-dsh-skydive.md)：给 dsh-skydive 上游的通用 Live View PR 范围建议。
- [phone-app.md](phone-app.md)：手机 App 功能、权限、无障碍桥与构建说明（侧重当前版本）。
- [desktop-app.md](desktop-app.md)：**Windows 安装版 MOSS 驾驶舱**：安装、首次配置、托盘应用、手机配套、卸载与源码打包。

## 资料整理原则

1. 当前事实以本目录为准；根 README 只做导航与最短启动。
2. 已完成的真机验证写进 `testing.md`，未验证项明确标注。
3. 本机配置、API Key、keystore、模型权重、APK 构建产物不进 Git。
4. 文档按当前常驻会话架构整理，旧的 headless 描述不再作为默认部署依据。
