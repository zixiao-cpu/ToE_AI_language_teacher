# snug 0.6.1 桌面试用版

这次交付两个桌面系统，共三个压缩包。可分别使用，也可下载 `snug-0.6.1-desktop.zip` 后选择其中一个。原有 Android 与网页 0.6.0 保留。

| 设备 | 选择的文件 | 启动 |
| --- | --- | --- |
| Intel、AMD 的 Windows 11 电脑 | `snug-0.6.1-windows-x64.zip` | 完整解压后打开 `snug.exe` |
| Windows 11 on Arm | `snug-0.6.1-windows-arm64.zip` | 完整解压后打开 `snug.exe` |
| macOS 14 及以上，Apple 芯片或 Intel | `snug-0.6.1-macOS-universal.zip` | 解压后打开 `snug.app` |

Windows 需要 Microsoft Edge WebView2 Evergreen Runtime。两份 Windows 程序都已包含 .NET。Windows 程序没有发布者签名。Mac 程序使用临时签名，未经 Apple 公证。运行前请核对来源、SHA-256 与设备安全策略。已有固定签名 Mac 开发版时，保留原应用，按[固定签名说明](../README.md#在本机固定开发签名)升级。

## 先试三件事

1. 在「模型 → 添加渠道」选择已启动的本机模型服务，核对地址和模型 ID。包内没有模型和密钥。使用云端模型时，先看发送预览再确认。
2. 在工作台粘贴长文。选择后段翻译，再点历史记录返回，确认全文、选段和结果都在。问答编辑框中回车换行，点击「发送问题」发送。
3. 把结果存到箱子，在笔记编辑框中按 `Ctrl + S` 或 `⌘ S` 保存。Windows 导入文档时会创建副本。Mac 只编辑选定目录里的 Markdown 文件，检测到外部改动时可另存副本。

## 修复与边界

- **长文与焦点**。修复多行粘贴丢尾段、旧选区覆盖新原文、切页后焦点丢失和紧凑窗口按钮遮挡。工作台按段处理，每段最多 8,000 个 UTF-16 码元。
- **笔记保护**。当界面进程中断而主程序仍在运行，Mac 尝试恢复上一次暂存的笔记，Windows 会在可恢复时提供「导出暂存草稿」。大笔记约每 250 毫秒更新一次内存快照，最后几次按键可能还没暂存。退出程序、断电或主进程崩溃后无法恢复这份快照。
- **本机模型**。本机生成单个请求最长 10 分钟，连续 90 秒没有响应数据时可提前结束。超过 10 秒还没出现正文时，工作台和问答会显示等待时长，重试后重新计时。Windows 会忽略纯注释心跳。用户可以随时停止。云端生成仍限 180 秒。对分片密钥回显、跨字节中文和中断的流增加了检查。
- **平台操作**。Windows 改善高缩放小屏、热键冲突和缺少运行时的提示。有中文字体但系统未自动选用时，提示页会优先使用已安装的中文字体。Mac 改进取词、截图取消、窗口重开和目录重复授权处理，保存前核对笔记内容，防止同大小、同修改时间的外部改写被覆盖。

## 实际窗口

- [翻译工作台](desktop/windows-translation.png)和[连续问答](desktop/windows-conversation.png)展示了 Windows ARM64 包连接本机模型的结果。页面由 Mac 上的离屏 Chrome 渲染，使用包内资源和 C# 服务。
- 在缺少 WebView2 的隔离虚拟屏幕上正常启动 Windows 包，检查了安装提示、复制下载地址、重试和关闭。可查看 [ARM64 的 800 × 600 窗口，200% 缩放](desktop/windows-arm64-200.png)和 [x64 的 1366 × 768 窗口，150% 缩放](desktop/windows-x64-150.png)。
- 在 Mac 离屏 WKWebView 中用真实本机模型检查了[等待提示](desktop/mac-local-wait.png)和[两段翻译结果](desktop/mac-local-translation.png)。另用固定回归样本检查了[窄窗口改写对比](desktop/mac-rewrite.png)和[长文末段选择](desktop/mac-passage.png)。

## 本机验收记录

程序、凭据样本、模型请求和打包均在本机处理。没有推送代码、运行远程 CI 或发布版本。Windows 压缩包由独立源码副本以相同 Git 版本标识离线重建，两个文件均与交付件逐字节相同。将合集解压到含中文和空格的目录，Mac 通过两个架构的自检。Windows 两个架构也在这类路径下通过了 PowerShell 窗口自检。

| 检查 | 结果和范围 |
| --- | --- |
| Windows 两种架构 | 从各自压缩包运行 EXE 和 PowerShell 7.7.1，x64 使用 Wine 10，ARM64 使用 Wine 12.0-rc3。断网虚拟屏幕上的核心、临时 DPAPI 和 WinForms 离屏窗口检查通过。替换为错误 EXE 的对照组被拦截，返回 61。另用 Wine 11 复核 x64 核心与 DPAPI。 |
| Windows 模型和界面 | 257 项 C# 检查通过。按各自架构加载 EXE 内的 .NET 程序集、页面和资源，以本机无头 Chrome 和进程管道代替 WebView2 消息传输。覆盖中文分片、认证、取消、文件读写、断开后的草稿另存和用户密钥隔离。 |
| Windows 运行时 | 没有原生 Windows 系统。Wine 中完整自检停在运行时初始化，返回 10。独立的 ARM64 测试程序显式加载微软 WebView2 159 固定版后，其渲染进程仍无法启动。保留浏览器沙盒。Windows 上的 WebView2 完整启动、账户凭据保护、托盘、真实快捷键、选区和系统文件框仍需实机验证。 |
| macOS 通用版 | 重新解压，验证两个架构的代码签名和资源。Apple 芯片原生和 Rosetta 下的 Intel 代码均通过包内自检，覆盖真实 WKWebView、原生通信、8,493 字符分段及模拟流式响应。没有使用 Intel 真机。 |
| Mac 功能回归 | 在独立目录运行 Swift、AppKit 和离屏 WKWebView。覆盖模型协议、文件冲突、记忆、分段、历史、问答及界面进程重载。未操作真实辅助功能授权、屏幕录制授权或用户前台应用。 |
| 共用界面 | Chrome 中的 42 组页面与视口组合及 6 种 Windows 窗口尺寸通过。另验了 2 MiB 中文笔记边界、输入法、保存撤销和焦点恢复。 |

在目标 Windows 桌面上使用 `.\Test-Snug.ps1 -IncludeWebView` 可检查完整运行时。Mac 可用 `./snug.app/Contents/MacOS/snug --self-test` 运行自检。详见[分步验收和复现命令](testing.md)、[Windows 使用与验收](../windows/README.md)。

## 慢速模型复测

使用本机 LM Studio 中已经存在的 Muse Glimmer 1.5 30B 模型，固定测试句为 `The sea was still half asleep.`，先问其中的 `still` 是什么意思，再追问去掉它有什么变化。所有模型请求只连接 `127.0.0.1`。

初次 Mac 实测时中英互译成功，问答触发原来的三分钟总时限。另一次同句测速只记录响应大小与时间，持续 280.7 秒，最长停顿为 8.45 秒。

修复后的 12 次调用均完成。三个客户端都把 `The release was delayed by two weeks.` 译为「发布推迟了两周。」。首问均解释了 `still` 表示「还、仍然」。追问没有重复这个词，模型结合前文说明，删去它后就不再强调这种状态的延续。

| 本机测试路径 | 英译中 | 中译英 | 首问 | 追问 |
| --- | ---: | ---: | ---: | ---: |
| Mac 原生 Swift 请求 | 90 秒 | 104 秒 | 322 秒 | 321 秒 |
| [Windows ARM64 包内页面和服务](desktop/windows-conversation.png) | 39 秒 | 58 秒 | 108 秒 | 320 秒 |
| [Windows x64 包内页面和服务](desktop/windows-x64-conversation.png) | 69 秒 | 61 秒 | 117 秒 | 216 秒 |

两份 Windows 包通过本机 Chrome 与各自的 C# 服务联调，问答额外要求用一句中文回答。测试核对了每次响应的 SSE 完成事件，以及追问发出时携带的首轮问题、回答和消息顺序。ARM64 与 x64 的追问分别收到了 624 和 615 个数据块。Mac 的四次调用直接使用 Swift 请求代码。

以上都是在同一台 Mac 本机运行同一个模型的单次记录，提示词和生成长度有所不同。耗时仅用于确认超时修复有效，不能用来比较系统或处理器的性能。

另在 Mac 的离屏 WKWebView 测试程序中完成了一次工作台操作。页面、动作和快捷键资源与通用包内文件逐字节相同。输入两段英文后点击停止，Swift 记录了请求取消，工作台保留两段原文。重试后第 10 秒显示等待时长，108 秒后两段译文均已显示。交换原文和译文，再从历史记录恢复，译文与首次完成时完全相同。最后将结果存入临时箱子，核对了磁盘上 Markdown 文件内的原文和译文。模型调用记录中只有一次取消和一次成功。测试结束后已卸载临时模型实例。

## 文件核对

| 文件 | SHA-256 |
| --- | --- |
| `snug-0.6.1-desktop.zip` | `644fb3695a9bd6cde22eb44509fb630ab8d644eba953510eed3bc8fc93e5a962` |
| `snug-0.6.1-windows-x64.zip` | `5a546e830d44fc9647c9c8b2e668c6bc131e18acb9eb61b07e0f80b14a36c69b` |
| `snug-0.6.1-windows-arm64.zip` | `6a2488c87deb5def1f68432cf3bf3b7fdf96439edd94fd854a583366002ffbc0` |
| `snug-0.6.1-macOS-universal.zip` | `d31fe7a6780d1c8f6510b4b8134bfe2a0ba42b23a5767342108b3fadb3f705cb` |
