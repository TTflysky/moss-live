# 更新记录

## [v1.4.1](https://github.com/TTflysky/moss-live/releases/tag/v1.4.1)　2026-12-30

[在 Gitee 下载](https://gitee.com/tang-changxu/moss-live/releases/tag/v1.4.1)　·　[在 GitHub 下载](https://github.com/TTflysky/moss-live/releases/tag/v1.4.1)　·　[查看实录](media/matrix-motion.gif)

- 新增可选主题「光晶矩阵」。你说话时以绿色显示，Moss 回答时以金色显示，晶块跟随双方音量变化。升级保留原来的主题。
- 对话记录、首页主题、接话积极度改为玻璃滑块。支持点按、横拖、取消和键盘选择。切换列表时分类栏保持在原位。
- 静止后停止刷新矩阵，弹窗打开、进入视频和切到后台时暂停绘制。支持系统减少动态效果。
- 本次更新不增加 Android 权限。音量驱动在设备本地完成。

## [v1.4.0](https://github.com/TTflysky/moss-live/releases/tag/v1.4.0)　2026-12-30

[在 Gitee 下载](https://gitee.com/tang-changxu/moss-live/releases/tag/v1.4.0)　·　[在 GitHub 下载](https://github.com/TTflysky/moss-live/releases/tag/v1.4.0)　·　[使用指南](GUIDE.md)

- **05　对话成果**　「对话记录 → 对话 → 工作区」可将对话、笔记和资料段落整理为 13 种草稿。支持翻卡、导图、编辑和独立副本，可导出 Word、PDF、Markdown 和 ICS。
- **07　模型与预算**　首页点用量栏，可以选择整理模型、预览预计用量、设置日月预算和待机挂断。填入省钱方案后需要保存才生效。预算来自本机估算，账单可能有延迟。
- **06　私人资料库**　导入文档或图片，在本机检索和定位来源。语音查找按组授权，默认关闭，也能指定单段开始新通话。
- **触控体验**　支持的 Android 设备空闲时预热设置面板，首次点击复用已有图层。对话记录预读首屏，减少重复布局和光照计算，保留原来的液态玻璃和动效。
- **通话状态**　修正部分设备冷启动时，较晚到达的连接事件令界面退回连接中的问题。

## [v1.3.0](https://github.com/TTflysky/moss-live/releases/tag/v1.3.0)　2026-12-30

[在 Gitee 下载](https://gitee.com/tang-changxu/moss-live/releases/tag/v1.3.0)　·　[在 GitHub 下载](https://github.com/TTflysky/moss-live/releases/tag/v1.3.0)　·　[使用指南](GUIDE.md)

- 01 长期记忆。聊天结束后，Moss 会尝试记下你说过的偏好、人物和决定。点「对话记录 → 对话 → 长期记忆」查看原句和上下文，也能更正、锁定或设为仅本机。
- 02 主动提醒。说「明天下午三点提醒我带三脚架」，挂断后到「待办」里确认。没说清时间的计划只列为待确认。待办按固定编号排列，可延期、完成、恢复，也可开启早报、晚间复盘和免打扰。
- 03 灵感胶囊。说「我突然想到……」，或长按应用图标选「记个灵感」。支持离线文字和两分钟短录音。文字灵感可以接着聊，或转成一条有编号的待办。
- 项目记忆与继续上次对话。正常挂断后在本机整理进展和下一步，下次提到同一项目时尝试接着聊。额外计费的模思 AI 归纳默认关闭。
- 首页保留绿色液态玻璃和声球，显示用量与预估费用。可单独授权查询积分余额，充值由模思官方钱包处理。

可从上一正式版或 1.2.0 体验版直接覆盖升级。提醒使用系统通知，准时提醒权限可选。本机离线短录音需要麦克风权限。

## [v1.1.8](https://github.com/TTflysky/moss-live/releases/tag/v1.1.8)　2026-12-29

[在 Gitee 下载](https://gitee.com/tang-changxu/moss-live/releases/tag/v1.1.8)　·　[在 GitHub 下载](https://github.com/TTflysky/moss-live/releases/tag/v1.1.8)

- 修复可用额度不足时误报「连接中断」。MOSS 返回明确的额度错误时，首页会提示「可用额度不足」。服务只返回计费拒绝时，显示「计费未通过」。
- 视频和语音使用相同的判断。通话中途收到计费错误，页面会保留具体原因。请求过于频繁时仍显示倒计时。
- 额度恢复后可点「重新连接」。应用不会自动拨号或重发刚才的声音和画面。

覆盖安装保留数据。未新增权限。[查看额度提示](media/billing.png)

## [v1.1.7](https://github.com/TTflysky/moss-live/releases/tag/v1.1.7)　2026-12-29

[在 Gitee 下载](https://gitee.com/tang-changxu/moss-live/releases/tag/v1.1.7)　·　[在 GitHub 下载](https://github.com/TTflysky/moss-live/releases/tag/v1.1.7)

- 打开设置、切换音色和返回时减少重复排版。声球保留全部细线，连续掉帧时自动调节绘制精度。长对话中，滚回去看字幕时不再被新消息拉到底部。
- 视频预览上直接显示「切到前置」或「切到后置」。点「转为语音」关掉镜头继续说话，点「挂断」结束整通对话。
- 开视频时减少重复配置和预览开销。视频不可用时优先保留语音，整通连接断开后可点「重连语音」。重新连接不会自动开启相机。

Android 7.0 起，适用于 arm64-v8a。签名沿用上一版，未新增权限。已在模拟器和本地网关验证，尚未在 Mate 30 真机上验证。

## [v1.1.6](https://github.com/TTflysky/moss-live/releases/tag/v1.1.6)　2026-12-29

[在 Gitee 下载](https://gitee.com/tang-changxu/moss-live/releases/tag/v1.1.6)　·　[在 GitHub 下载](https://github.com/TTflysky/moss-live/releases/tag/v1.1.6)

- 玻璃弧光随背景和声球光晕映色。按钮位置、手势和通话操作保持不变。
- 轻点、返回和切换有了水滴声，通话中自动静音。
- 在「设置 → 音色与语速」关闭交互音效，点「完成」保存。
- 两个发行接口都不可用时，应用可以读取官方仓库中的备用版本清单。

Android 7.0 起，适用于 arm64-v8a。可覆盖升级，未新增权限。每个控件分别计算环境光，不读取摄像头画面或字幕。

## [v1.1.5](https://github.com/TTflysky/moss-live/releases/tag/v1.1.5) · 2026-12-29

- 适配 120 Hz 高刷屏。声球和波形跟随屏幕刷新，设置、返回和下滑关闭更跟手。
- 修复首次通话时短回复可能没有声音的问题，播放状态按实际播放进度更新。
- 视频对话回来了。点「视频」选镜头，边看边聊，切到后台或锁屏时自动关相机，语音通话可以继续。
- 首页会提示新版。先看更新内容，再选择下载，进度走完后会打开系统安装确认。
- 新图标融合了声波和镜头。按钮按下时有高光，松手时轻轻回弹。

安卓安装包支持 arm64-v8a，Android 7.0 起。视频权限按需申请，语音对话独立可用。[使用指南](GUIDE.md)　·　[Gitee 发行页](https://gitee.com/tang-changxu/moss-live/releases/tag/v1.1.5)

## [v1.1.1](https://github.com/TTflysky/moss-live/releases/tag/v1.1.1)　·　2026 年 12 月 29 日

**私人语音助手**　Android 7.0+，64 位 ARM，版本代码 9。[Gitee 发行页](https://gitee.com/tang-changxu/moss-live/releases/tag/v1.1.1) · [使用指南](GUIDE.md)

- 手机可直接连接 MOSS 实时语音服务。首次需配置个人 API 密钥，使用当前官方服务地址 `api.moss.cn`。移除旧版的电脑控制、手机控制、屏幕共享和工具桥接。
- 深绿半透明面板、圆角通话栏和即时按压反馈。声球与声波可切换，文字另行排版。绿色表示倾听，琥珀色表示思考或回答，红色给出异常提示。
- 支持对话中插话、静音和实时字幕。改进连接互斥、取消、弱网提示和限流等待。收到 429 后保留倒计时，到期由你手动重试。
- 可管理音色、语速、称呼、个人记忆、服务端记忆范围、历史记录和可选的本机声纹识别。
- 「设置 → 检查更新」显示下载进度，检查安装包后交由系统确认安装。
- 新版采用[个人使用许可](LICENSE)。公开仓库提供下载、说明、演示与反馈渠道，支持[文档 PR](CONTRIBUTING.md)。

本次针对新版界面、模拟通话、弱网和升级路径做了测试。具体网络状态、机型和账号权限会影响使用体验。

## 历史版本

旧版文件、使用方式和授权条件请查阅对应历史版本。旧版部分功能已经退出当前客户端。

| 版本 | Gitee | GitHub |
| --- | --- | --- |
| v1.0.4 | [发行记录](https://gitee.com/tang-changxu/moss-live/releases/tag/v1.0.4) | [发行记录](https://github.com/TTflysky/moss-live/releases/tag/v1.0.4) |
| v1.0.1 | [发行记录](https://gitee.com/tang-changxu/moss-live/releases/tag/v1.0.1) | [发行记录](https://github.com/TTflysky/moss-live/releases/tag/v1.0.1) |

[回到首页](README.md)
