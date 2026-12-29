[![Moss Live 动图。光球切换为波形，接着倾听、回答并展示实时字幕。](media/moss-live.gif)](media/conversation.gif)

# Moss Live · 私人语音助手

**[下载 Android 安装包 · Gitee](https://gitee.com/tang-changxu/moss-live/releases/download/v1.1.8/moss-live-v1.1.8.apk)**　 ·　 **[从 GitHub 下载](https://github.com/TTflysky/moss-live/releases/download/v1.1.8/moss-live-v1.1.8.apk)**　 ·　 [第一次使用](GUIDE.md)　 ·　 [更新日志](CHANGELOG.md)

说到一半改主意，直接打断 Moss 就好。把没理清的想法讲出来，让它帮你梳理，或是在听完之后帮你换一种说法。你可以随时静音、展开字幕，也可以决定哪些偏好值得留下。

**v1.1.8**　·　Android 7.0 及以上　·　arm64-v8a　·　约 32.3 MiB　·　个人非商业使用

> 这是个人开发的独立客户端。首次使用需要自己的 MOSS API 密钥、实时语音权限和网络连接，服务可能计费。手机可以独立使用，无需电脑、无障碍服务或屏幕共享。

## 开始第一段对话

1. **安装。** 点击上方任一下载链接，打开 `moss-live-v1.1.8.apk`。从发行页下载时请选 APK，自动生成的 ZIP 或 tar.gz 仅含公开资料。
2. **连接。** 在 [MOSS 开放平台](https://platform.moss.cn/) 的控制台创建密钥，确认账号可使用实时语音。打开右上角「设置 → 语音服务」，粘贴密钥并点「完成」。[官方快速开始](https://platform.moss.cn/docs/getting-started/quickstart)
3. **开口。** 点「开始对话」并允许使用麦克风。等界面显示「我在听」，试着说“明早要开会，我的想法有点乱。先听我讲完，再帮我整理成三点。”

绿色表示倾听，琥珀色表示思考或回答，红色时请看屏幕上的具体提示。想切换显示，点左下角的波形按钮。对话中麦克风按钮负责静音，右下角可展开字幕。

想让 Moss 看看眼前的东西，点「视频」选择前置或后置摄像头。等到「发送中」再提问。在预览上点「切到前置」或「切到后置」切换镜头。**静音后画面仍会继续发送**。点「转为语音」只关镜头，点「挂断」结束整通对话。切换应用或锁屏时，Android 会保留语音通话并关闭相机。可通过通知挂断。

## 看看实际界面

1.1.8 会单独提示可用额度不足或计费未通过。出现这类提示时，先检查 MOSS 账户，再手动重连。[查看提示和排查步骤](GUIDE.md#遇到问题)

1.1.7 优化了设置切换、声球和视频预览。连续说话时字幕按帧刷新，上翻查看之前的话时，新消息不会把你拉回底部。

玻璃边缘会映出周围的绿色和声球光晕。轻点、切换和返回时有短促的水滴声，通话中自动静音。想安静使用，可以在「设置 → 音色与语速」关闭「交互音效」，再点「完成」。

| 声球首页 | 声波视图 | 设置与隐私 |
| :---: | :---: | :---: |
| [![Android 首页](media/home.png)](media/home.png) | [![波形显示](media/wave.png)](media/wave.png) | [![设置面板](media/settings.png)](media/settings.png) |

| 正在倾听 | 正在回答 | 实时字幕与插话 |
| :---: | :---: | :---: |
| [![倾听](media/listening.png)](media/listening.png) | [![回答](media/answering.png)](media/answering.png) | [![字幕](media/captions.png)](media/captions.png) |

[竖屏动图](media/conversation.gif)　 ·　 [填写密钥](media/account.png)　 ·　 [音色与语速](media/voice.png)　 ·　 [限流提醒](media/limit.png)　 ·　 [隐私与使用许可](media/terms.png)

| 选择镜头 | 首页更新提示 | 下载进度 |
| --- | --- | --- |
| [![选择前后镜头](media/camera.png)](media/camera.png) | [![首页查看更新内容](media/update.png)](media/update.png) | [![下载进度，可取消](media/progress.png)](media/progress.png) |

首页、波形、镜头和设置来自 Android 应用。字幕和动图用本地模拟会话录制。更新弹窗与进度条使用测试版本演示，实际版本以发行页为准。点击任意截图可看原图。

## 让 Moss 更了解你

- **称呼和习惯**　在「我的助手」写下希望的称呼和回答方式，比如“先给结论，再说两个理由”。
- **个人记忆**　启用时可以说“记住我喜欢简短的回答”。结束后到「我的记忆」核对，随时移除。选取的记忆会随会话发送给语音服务。
- **聊天记录**　Android 默认在本机保存文字记录。关闭保存开关只影响之后的对话。服务端记忆另行设置，默认仅限本次。
- **声纹识别**　可选的本机功能，需要单独录入。切换首页波形只改变显示方式。

遇到 429，请等倒计时结束再手动重连。持续出现时检查账号额度和并发使用情况。更多问题见 [安装与排障](GUIDE.md#遇到问题)。

## 更新、反馈与许可

**本版适配高刷屏**，声球和波形跟随屏幕刷新，最高帧率取决于系统、WebView 和当前负载。优化了设置页开合、下滑回弹和首次通话的短句播放。

首页空闲时会提醒新版本。点下载后可看进度，包名、版本和签名通过检查后，系统会询问是否安装。也可在「设置 → 检查更新」手动检查或关闭提醒。

[反馈问题](https://github.com/TTflysky/moss-live/issues)　 ·　 [参与文档 PR](CONTRIBUTING.md)　 ·　 [数据与隐私](PRIVACY.md)　 ·　 [个人使用许可](LICENSE)　 ·　 [第三方声明](THIRD_PARTY_NOTICES.md)

**个人开发，保留权利。** 新版客户端闭源，公开仓库用于下载、教学与反馈。欢迎分享官方链接、修正文档和提交使用建议。未经书面授权，请勿搬运安装包、套壳分发或商用。历史版本的授权以其对应版本随附的许可为准。

© 2026 tang-changxu · [Gitee](https://gitee.com/tang-changxu/moss-live) · [GitHub](https://github.com/TTflysky/moss-live)
