# 第三方组件与权利声明 / Third-Party Notices

本仓库作者原创部分适用根目录 [LICENSE](LICENSE)（源代码可见，非商业用途可直接使用；商业使用须事先获得作者明确书面许可）。下列第三方组件仍属于其原作者/权利人，并适用各自原许可或条款；本仓库的 LICENSE 不改变这些条款，也未获得任何再许可或转授权。

| 组件/来源 | 说明 | 原权利/许可提示 |
| --- | --- | --- |
| `desktop/skydive-pc/` | 基于上游 `dsh-skydive` 0.2.0 的 fork（包名 `dsh-skydive-pc`、`0.2.0-fork.1`），改动见 `FORK.md`、`win-flow.mjs` | 上游包未在仓库中声明许可证；相关权利归原作者所有。上游或其作者另有条款时，以上游条款为准；未获上游及作者许可前不得使用/分发该 fork |
| DSH / dsh-skydive 插件宿主 | DSH 工具、MCP 客户端、插件协议与相关名称 | 归 DeepSeek / 其权利人所有；使用 DSH 桌面端须遵守其许可与条款 |
| MOSS-Live-1.1 服务与实时协议 | 语音实时会话服务、模型与接口 | 归 MOSS 平台及其权利人所有；使用本应用时须自行遵守平台条款，并自行准备 API Key（仓库不包含） |
| Node.js 运行时 | Windows 安装包 `runtime/node.exe`、便携包内置 | Node.js 是 MIT 许可软件，Copyright OpenJS Foundation 及贡献者；许可全文：<https://github.com/nodejs/node/blob/main/LICENSE> |
| 7-Zip SFX 模块 | `MOSS-Cockpit-Setup.exe` 使用的 `7z.sfx` | 7-Zip 许可（GNU LGPL + unRAR 限制）；见 <https://www.7-zip.org/license.txt> |
| ONNX Runtime | Android APK 内 `libs/arm64-v8a/libonnxruntime.so` | ONNX Runtime 原许可（MIT）；见 <https://github.com/microsoft/onnxruntime/blob/main/LICENSE> |
| CAM++ 3D-Speaker 声纹模型 | Android APK 内 `assets/voiceprint/campplus_zh.onnx` | 归原模型发布者/权利方所有，按其原始发布条款使用 |
| Android / 系统 UIA / PowerShell 等运行环境 | 运行依赖 | 归各自权利人所有，使用须遵守相应系统与 SDK 条款 |

## 不包含在仓库中的组件

- MOSS API Key、DSH 访问令牌、签名 keystore 未入库；`android/moss.json`、`server/config.json`、`desktop/config.json` 仅为本机配置，已被 `.gitignore` 排除。
- 大文件 `campplus_zh.onnx`、`libonnxruntime.so`、APK、安装包仅作为发布附件或本机构建产物，不属于源码仓库内容；其第三方部分受各自原许可约束。

## 使用前提醒

非商业使用按本仓库 [LICENSE](LICENSE) 直接允许；**任何商业使用前须事先获得本仓库作者 @tang-changxu 明确的书面许可**。第三方组件条款未必允许将本仓库中作者的原创代码用于商业、再分发或其他用途，第三方许可也不免除你对原始权利人的义务；若上游/第三方权利人提出要求，以其要求为准。
