# 第三方组件与权利声明

Moss Live 是个人开发的客户端。语音模型、项目依赖和第三方名称分别归其权利人所有。作者的[个人使用许可](LICENSE)只覆盖其有权许可的部分。使用第三方组件不表示相应项目或服务方为本客户端背书。

## 1.4.0 Android 软件包

| 组件 | 用途与来源 | 随附许可 |
| --- | --- | --- |
| ONNX Runtime 1.20.0 | [Microsoft ONNX Runtime](https://github.com/microsoft/onnxruntime/tree/v1.20.0)，用于本机声纹推理，含 Java 绑定与 arm64 库 | [MIT 许可](licenses/ONNX-Runtime-LICENSE.txt) · [上游第三方声明](licenses/ONNX-Runtime-NOTICES.txt) |
| CAM++ 中文声纹模型 | [ModelScope 模型页](https://www.modelscope.cn/models/iic/speech_campplus_sv_zh-cn_16k-common) · [3D-Speaker](https://github.com/modelscope/3D-Speaker) · [sherpa-onnx 分发文件](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models) | [Apache License 2.0](licenses/Apache-2.0.txt) |
| PDF.js 6.5.438、Adobe CMaps | [Mozilla PDF.js](https://github.com/mozilla/pdf.js) 与随包的字符映射表，用于离线读取文字 PDF | Apache-2.0 及映射表随附声明，见 [文档组件声明](licenses/Document-Readers.txt) |
| 表格、文档与 HTML | [fflate](https://github.com/101arrowz/fflate)、[saxes](https://github.com/lddubeau/saxes)、[htmlparser2](https://github.com/fb55/htmlparser2) 及依赖组件 | MIT、ISC、BSD-2-Clause 等，见 [文档组件声明](licenses/Document-Readers.txt) |
| WebView 兼容 | [core-js 3.51.0](https://github.com/zloirock/core-js/tree/v3.51.0)，为 PDF 阅读线程补齐旧版运行环境需要的接口 | MIT，见 [文档组件声明](licenses/Document-Readers.txt) |
| MOSS 实时语音服务 | 用户通过自己的密钥连接 `api.moss.cn`。在线语音模型及其权重不随客户端分发 | 由服务商的用户协议及账号条款约束 |

声纹模型原文件名为 `3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx`。打包时改用文件名 `campplus_zh.onnx`，未更改模型内容。SHA-256 为 `e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25`。应用内的第三方文本副本位于 APK 的 `assets/notices/`。

构建时使用 [esbuild](https://github.com/evanw/esbuild) 进行前端打包。构建程序本身不随客户端分发。演示取自本项目运行界面，使用预设字幕与系统字体，不含真实用户数据。

新版应用图标使用 Prompt Pop 生成的独立图稿，并针对各平台进行了裁切和尺寸适配。演示素材均来自本应用。

界面使用作者自制的 [Liquid Glass](https://github.com/TTflysky/liquid-glass) 柔光材质。© 2026 TTflysky / tang-changxu。该组件的许可请见 [Liquid Glass 许可](licenses/Liquid-Glass-LICENSE.txt)。

交互提示音由 OpenAI Sound 为本项目生成，经剪辑、淡入淡出和音量调整后随应用提供。未使用其他操作系统的提示音文件。

## 历史版本

旧版本依赖和授权记录保留在相应版本中，例如 [v1.0.4 的第三方声明](https://github.com/TTflysky/moss-live/blob/v1.0.4/THIRD_PARTY_NOTICES.md)。当前安装包不包含旧版的 DSH、设备控制模块或 PC 安装程序。
