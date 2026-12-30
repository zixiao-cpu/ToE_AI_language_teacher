# ![toe-AI · 本地大模型能做什么？](docs/toe-AI-cover.jpg)

在自己的电脑上跑起大模型，除了聊天，还能拿它做什么？**toe-AI** 想从每天都要重复的操作里找答案。

比如读论文时，只想弄懂眼前这句话。如果选中它就能看译文，就省去了复制原文、切换窗口、再打一遍「帮我翻译」这几步。toe-AI 把你用 LM Studio 或 Ollama 跑起来的本地模型接到划词菜单和截图工具里，也让你把常用指令存成按钮。

[下载 toe-AI](#下载) · [连接本地模型](#配置模型服务) · [试做一个自己的按钮](#把常用提示词存成按钮)

## 从这几件小事试起

- **读外文时**，在 Mac 上选中一句话，点「翻译」就能在浮窗里看译文。读到 *The sea was still half asleep.*，还可以选「问答」，追问「去掉 *still*，意思会怎么变？」
- **写邮件时**，如果觉得「请尽快回复」太生硬，可以用「润色改写」试试礼貌邮件的语气，对照标出的增删，再决定怎么写。
- **整理资料时**，框选 PDF 里复制不出来的表格，让本地视觉模型按行列还原，核对后粘贴到 Excel。遇到公式，也可以转成 LaTeX。
- **回看笔记时**，打开存到「箱子」里的会议记录，点「本机问答」，直接问「这次讨论还有哪些问题没定下来？」

### 把常用提示词存成按钮

比如，每次开完会都要从一大段记录里找出谁答应了做什么。打开「设置 → 微动作 → 新增动作」，把动作命名为「提取待办」，在「系统指令」里填入下面这段话。

> 只列出记录里明确约定的待办事项。每行写一件事，依次列出任务、负责人和截止日期。原文没写的字段标成「待确认」，不要把讨论中的建议当成已经决定的任务。

点「保存动作」。下次把会议记录粘贴到工作台，选「提取待办」执行，就不用再写一遍要求了。

![toe-AI 0.6.3 在 macOS 上的微动作设置，右上角可新增动作](docs/desktop/toe-AI-actions.png)

安装包不含模型权重或 API Key。本机模式连接这台设备上的模型服务，连接失败不会自动切到云端。也可以自行接入云端服务，发送前能预览并确认请求。详见[数据流向](#数据流向)。

## 下载

[toe-AI 0.6.3 发布页](https://github.com/zixiao-cpu/toe-AI/releases/tag/v0.6.3) · [下载全部桌面版](https://github.com/zixiao-cpu/toe-AI/releases/download/v0.6.3/toe-AI-0.6.3-desktop.zip) · [SHA-256 校验值](https://github.com/zixiao-cpu/toe-AI/releases/download/v0.6.3/SHA256SUMS.txt)

| 平台 | 下载 | 第一次打开 |
| --- | --- | --- |
| [macOS 14 及以上](#macos-构建与升级) | [Apple 芯片和 Intel 通用包](https://github.com/zixiao-cpu/toe-AI/releases/download/v0.6.3/toe-AI-0.6.3-macOS-universal.zip) | 解压后打开 `toe-AI.app`。按 `⌥ D` 读取选区，按 `⌥ S` 框选截图。 |
| [Windows 11](windows/README.md) | [Intel / AMD 选 x64](https://github.com/zixiao-cpu/toe-AI/releases/download/v0.6.3/toe-AI-0.6.3-windows-x64.zip) · [Arm 选 ARM64](https://github.com/zixiao-cpu/toe-AI/releases/download/v0.6.3/toe-AI-0.6.3-windows-arm64.zip) | 完整解压后打开 `toe-AI.exe`。需安装 WebView2 Evergreen 运行时。按 `Ctrl + Alt + D` 取词，按 `Ctrl + Alt + S` 框选。 |
| [Android 8.0 及以上](android/README.md) | [APK 安装包](https://github.com/zixiao-cpu/toe-AI/releases/download/v0.6.3/toe-AI-0.6.3-android.apk) | 系统 WebView 需支持 Chromium 105 及以上。安装后选中文字，点「用 toe-AI 处理」，也可通过系统分享发送内容。 |
| [网页版](web/README.md) | [网页和本机启动器](https://github.com/zixiao-cpu/toe-AI/releases/download/v0.6.3/toe-AI-0.6.3-web.zip) | 解压后在含 `server.mjs` 的目录下用 Node.js 22.12+ 运行 `node server.mjs`，再打开 [127.0.0.1:4186](http://127.0.0.1:4186/)。 |

**从旧版升级**时，先保存草稿、备份重要笔记并退出旧版。toe-AI 保留了原应用标识和数据目录。网页版要用原来的浏览器和访问地址才能读取已存数据。各端的笔记可以通过 Markdown 文件转移。

请核对下载文件的 SHA-256。macOS 通用包使用临时签名，未经公证，系统可能要求重新授权。已有固定签名的开发版请按[原签名方式](#在本机固定开发签名)升级。Windows 程序未做发布者签名。Android APK 使用本机测试证书，覆盖安装需要与旧包签名相同。

### 第一次使用

1. 启动本机 LM Studio 并加载模型，或在「模型 → 添加渠道」选择 Ollama 或云端服务。手机上的 `127.0.0.1` 指手机自己。没有本机服务的手机可接入自己的 HTTPS API。
2. 在工作台粘贴原文并选择动作。点击执行按钮，或在原文框按 `Ctrl + Enter`（Mac 上按 `⌘ Enter`）。云端生成会先显示目标地址、模型、消息和相关记忆。想继续追问可打开「问答」。
3. 处理结果需要长期保留时，点「存到箱子」。退出客户端或刷新网页会清空对话、工作台历史和短期记忆。**网页密钥刷新后需重新填写**。

[旧版翻译截图](docs/desktop/windows-translation.png)和[连续问答截图](docs/desktop/windows-conversation.png)来自 0.6.1 Windows ARM64 包。测试在 Mac 上用 Chrome 加载包内页面，调用同一包内的 C# 服务和本机 Muse Glimmer 模型。详见[模型实测记录](docs/desktop-0.6.1.md)。

在 macOS 的离屏 WKWebView 中可看到[本机模型等待提示](docs/desktop/mac-local-wait.png)和[双段翻译结果](docs/desktop/mac-local-translation.png)。另保留了[早期 Mac 工作台](docs/translation.png)、0.6.0 网页版[翻译](docs/web-translation.png)、[连续问答](docs/web-conversation.png)和手机宽度的[翻译](docs/mobile-translation.png)、[连续问答](docs/mobile-conversation.png)。

### 从源码生成各端

在当前版本的源码根目录运行 `npm ci`。需要 Node.js 22.12 或更新版本。各平台编译环境与安装方法见上表中的专门说明。

| 命令 | 环境与结果 |
| --- | --- |
| `npm run package:web` | 生成 `build/web/`，包含网页、零第三方依赖的启动器和使用说明。源码根目录可直接用 `npm run serve:web` 启动已构建的工作台。 |
| `npm run build:windows` | 使用 .NET 10 SDK 交叉构建，在 `build/windows/` 生成 x64、ARM64 两份自带运行时的 ZIP。界面单独构建到 `.build/windows/ui/`，不覆盖本机网页目录。 |
| `npm run build:android` | 在 macOS 或 Linux x64 上使用 JDK 17 或 21，脚本启用无界面模式，输出 `build/android/` 下的已签名 APK。 |
| `npm run package:macos:universal` | 在 Mac 上打包 Apple 芯片和 Intel 通用版到 `build/macos/`，从成品中执行离屏自检，保留原有 `build/toe-AI.app` 和本机签名配置。只需本机架构可用 `npm run package:macos`。 |
| `npm run package:desktop` | 校验三个已生成的桌面包和摘要，再汇总到 `build/`。需要 Python 3。只检查现有合集可用 `npm run package:desktop -- --verify`。 |

### macOS 构建与升级

需要 Apple Command Line Tools（含 Swift 和 macOS SDK）。在安装好依赖的源码根目录运行 `npm start`，构建并打开 `build/toe-AI.app`。如仅需打包，运行 `npm run build`。首次试用可以用临时签名。长期在本机开发，建议在首次授予系统权限之前配置固定签名。

只检查前端构建和原生编译时，运行 `npm run build -- --verify-only`。它不会创建或替换应用包。

toe-AI 沿用旧版（snug 和 ToE）的应用标识、模型配置、钥匙串服务和本机数据目录。首次切换时，请先保存需要的对话和草稿，再从菜单栏退出旧版并打开新版。旧版阅读、单词本与复习功能已移除。程序不会读取、迁移或删除旧版 SQLite 数据。查看历史收藏仍需使用原版应用。

### 在本机固定开发签名

在项目目录执行一次 `npm run signing:local`，再运行 `npm start`。更新前先从菜单栏退出旧版。之后直接使用 `npm run build` 或 `npm start` 即可。

- 设置命令在登录钥匙串中查找并复用 `ToE Local Development`。首次创建的自签名证书有效期为十年，私钥通过内存管道导入，设为仅签名、不可导出。该命令不修改系统信任或隐私授权。
- 当前项目的 `.toe-signing-identity` 只记录公开证书指纹，Git 已忽略。重新克隆后在新目录运行同一设置命令即可复用本机证书。不要删除钥匙串中的签名身份。
- 证书不可用、签名配置冲突或已签名版本的身份不兼容时，打包会停止并保留原应用。若只丢失了指纹文件，可重新运行设置命令。回归测试使用独立可执行文件。
- 已有 Apple 开发证书时，可以在尚未配置本地证书的项目中使用 `TOE_SIGN_IDENTITY` 指定证书指纹。以上本机开发包未经 Apple 公证，公开发行需[另行签名和公证](https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-the-mac/)。

### 配置模型服务

打开 **模型 → 添加渠道**。可先粘贴 Key 再填写地址，也可从「常用平台」选预设。点击「一键接入」后，toe-AI 会向该地址请求模型列表并启用首个候选。读取列表成功只表示服务返回了模型，实际对话权限以服务商为准。

![模型页示例，使用离屏测试渠道展示收藏、切换和接入入口](docs/models.png)

- **智能粘贴**支持整段中文配置、环境变量、简单 JSON 和带明文参数的 CC Switch 供应商链接。在地址框或密钥框粘贴，核对实际目标地址后再接入。toe-AI 不主动读取剪贴板。
- **高级设置**可修改名称、协议和模型 ID。列表接口不可用时，填写一个或多个 ID 并选择「只保留手填模型」，保存时跳过验证。点模型右侧的测试图标可发送固定短句 `Good morning.` 验证，服务商可能计费。
- **切换模型**时，点击问答输入框或工作台顶部的模型名称。可以搜索、用方向键选择、回车确认。问答与工作台共用当前选择，箱子的本机问答只列出本地渠道。
- **管理渠道**时，点击渠道名称，可以刷新、编辑或移除。点星标收藏模型。「设置 → 模型设置」仍可用，换地址或协议会保留原渠道。
- **使用记录**按渠道显示本次运行的动作、模型、时间、结果状态和耗时。仅在内存保留最近 200 次，支持手动清空。

| 服务 | 如何准备 |
| --- | --- |
| [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) | 下载对话模型，在 Developer 中启动本地服务器。默认地址为 `http://127.0.0.1:1234/v1`。 |
| [Ollama](https://docs.ollama.com/api/openai-compatibility) | 下载并启动本机模型，选择 Ollama 预设。默认地址为 `http://127.0.0.1:11434/v1`。 |
| 自定义本机服务 | 填写 OpenAI 兼容接口地址。原生客户端只允许 `localhost`、`127.0.0.1` 和 `[::1]`。网页请使用前两种。 |
| 云端 API | 使用自己的 Key 直连所填 HTTPS 地址。内置 OpenAI、DeepSeek、Claude、Gemini、通义千问、智谱、Kimi、火山方舟等预设。支持 OpenAI Chat Completions、[Responses](https://developers.openai.com/api/docs/guides/streaming-responses/)、[Anthropic Messages](https://platform.claude.com/docs/en/api/messages/create) 和 [Gemini 原生接口](https://ai.google.dev/api/generate-content)的文本对话。 |
| toe-AI 中转站 | 在「模型服务」点「接入 toe-AI」。使用运营方提供的中转地址和用户 Key。预填地址的发行包只需填写 Key，接入后可在渠道详情查询剩余调用次数。[配置桌面发行包和独立 API 服务](relay/README.md)。 |

本地可点击「读取本地模型」选择模型。留空时，toe-AI 通过 `GET /v1/models` 选择第一个候选，跳过常见嵌入、重排和云端模型名。服务不支持列出模型时，请手动填写 ID。首次加载模型可能较慢。

在本机使用 Muse Glimmer 1.5 时，如果模型服务明确报告 Jinja 对话模板解析失败且尚未输出译文，toe-AI 会用同一服务、同一模型的[文本补全接口](https://lmstudio.ai/docs/developer/openai-compat/completions)重试一次。其他模型和云端服务不会触发此重试。遇到模板错误时，也可以在设置中手动选择其他对话模型并测试连接。

### 在 macOS 用 CC Switch 配置编程工具

打开「模型 → 工具配置」，选择已保存 Key 的渠道和模型。点击 Claude Code、Codex、Gemini CLI 或 OpenCode 旁的「一键配置」。核对后，toe-AI 通过[供应商导入协议](https://github.com/farion1231/cc-switch/blob/main/docs/guides/deeplink-site-integration-guide-zh.md)把地址、模型、协议和明文密钥交给本机已验签的 CC Switch。在 CC Switch 的确认窗口选择是否切换。

Claude Code 和 Codex 使用非原生协议时要在 CC Switch 启用本地路由。Gemini CLI 只接受 Gemini 原生协议。工具检测只查常用的可执行文件路径。toe-AI 不读取、覆盖 CLI 配置文件，也不自动安装软件。移除 toe-AI 渠道不会撤销已导出的凭据。

## 常用操作

| 入口 | 用法 |
| --- | --- |
| 工作台 | 选择动作，在左栏输入原文。翻译可交换中英文。润色可切换简洁、礼貌邮件、地道英文、学术、仅纠错五种语气，右栏标出增删，支持还原、复制和收藏。 |
| 问答 | 输入任务或问题，回车换行，点击输入框右下角的箭头发送。侧栏可新建、搜索和切换对话。每段对话独立保留草稿和追问上下文。 |
| 箱子 | 选择或新建箱子。搜索文件名或正文，查看 Markdown、修改内容、添加备注、移动、改名或针对条目发起本机问答。 |
| 记忆 | 分别查看、搜索和管理短期记忆、个性记忆和长期记忆。点「微动作设置」可选择哪些动作能用记忆。 |
| 模型 | 添加或切换本地与云端渠道、收藏模型、查看调用记录。macOS 另可配置编程工具。 |
| 设置 → 微动作 | 新增或编辑动作，配置提示词、入口、输出方式，勾选记忆类型和适用范围。可排序、停用、删除自定义动作或恢复内置动作的默认配置。变更立即生效。 |
| 设置 | 在常规中设置默认字号和译文语言。macOS 还可设置划词方式和仅菜单栏运行。修改常规或模型设置后点「保存设置」。 |

macOS 鼠标划词默认显示动作条，也可改为只响应快捷键。本机模式另可自动翻译。动作条的更多菜单显示其余动作。点浮窗上的关闭按钮或按 Esc 退出。问答生成时，第一次按 Esc 停止生成。关闭主窗口后仍可通过菜单栏操作 toe-AI。

在结果浮窗点「在工作台打开」时，如果工作台已有内容，会先询问是否替换。点「取消」或在确认时关闭主窗口，会回到浮窗，保留两边的内容。

### 长文处理

工作台和附带原文的问答会保留长文全文，每段最多 8,000 个 UTF-16 码元。使用「上一段」「下一段」或段落列表切换。需要跨段引用时，打开「全文选段」，用鼠标或触摸选中文字，也可输入起止位置。**一次只处理所选段落**，其余原文不会随请求发送。

- 切段后再返回，可查看同一动作已完成的结果。编辑全文或更换动作、语言等处理条件会重置结果，重要内容请先收藏。
- 问答按段分别保留草稿与上下文。开始对话后原文锁定。单个问题最多 2,000 个 UTF-16 码元，追问最多附带最近六轮完整问答，历史总量最多 12,000 个码元。
- 切换模型时，进行中的请求仍使用原模型。旧结果会标明来源，重试使用当前模型。

### 多会话问答

- 点击「新对话」开始另一个话题。切换对话时，正在生成的回答会留在原会话继续。可按标题搜索、重命名或删除对话。对话和草稿只保留到退出 toe-AI，需要长期保留的回答可点书签存到箱子。
- 点击停止或按 Esc 可中断生成，查看已输出的内容。停止或请求失败后可点「重试」。点最近一条回答下的「重新生成」，成功后才会替换原回答。追问只附带当前会话中已完成的问答。
- macOS 可在划词或截图动作条中选择「问答」。从箱子点「本机问答」会打开独立的本机会话。

### macOS 识别开关与快捷键

按 `⌥ ⇧ D` 或点菜单栏的「关闭识别」，可一起暂停自动划词、手动划词、截图取文和粘贴图片识别。仍可输入文字或粘贴文本。再按一次或从菜单栏「开启识别」即可恢复原来的划词方式。退出后仍记住开关状态。

本文列出的是默认按键。在「设置 → 常规 → 快捷键」点击右侧按键，再按新组合键，最后点「保存设置」。「执行动作」用于工作台和结果浮窗。划词、截图和识别开关是全局快捷键。

- 使用 ⌘、⌥、⌃ 中的一个或多个搭配主键，可加 ⇧，也可单独使用 F1 至 F20。「执行动作」还支持 Enter 或 Shift Enter。
- 录入时按 Esc 取消，按 Delete 清除当前绑定。「恢复默认」重置全部快捷键，保存后生效。按键冲突时更换组合键，或先清除占用它的绑定。
- macOS 常用编辑、窗口操作和 Esc 取消保持原有行为。关闭识别时，划词与截图的全局快捷键会被释放。

划词需要辅助功能权限，截图需要屏幕录制权限。仅在工作台输入时不需要这些权限。无法取得选区时可试用截图。

## 公式与表格

在 Mac 上按 ⌥ S 框选一道公式、一张表格或一段图文，选“公式与表格”。浮窗自动转换，左上角可以指定格式。也可以在工作台选择同名动作，粘贴图片、文本或点击“截图”，再点“转换”。Windows 可从托盘快捷键框选，安卓可通过系统分享送入图片。Windows、安卓和网页均可在「公式与表格」选择本机的 PNG、JPEG、WebP 图片，单张最多 12 MiB。这三端的图片转写需要本机视觉模型，没有内置系统 OCR。

- **公式**可直接改写 LaTeX 源码。“复制 LaTeX”适合公式编辑器，“复制 Markdown”会加上独立公式定界符。
- **表格**可逐格修改。“复制表格”用制表符分列，粘贴到 Excel 或 Numbers 时保留空格位。可能被识别为可执行公式的文本会加单引号保护。“复制 Markdown”适合笔记。现成的 Markdown 表格和制表符表格可以直接转换。
- **混排**保留正文、标题、公式和表格的 Markdown 结构。自动识别会区分独立公式、夹有公式的英文段落和相邻的多个公式块。只需修复错行和断词时选“整理文字”。

在工作台校对后，复制、存到箱子和从「本次记录」恢复都会使用最新的校对值。更改默认译文语言会保留当前转换结果。记录中不保存原图，退出前可将需要保留的内容存到箱子。

本机模式下，选“原图”需使用能看图的模型。在 Mac 上可以切换到“识别文字”校正后再转换。云端只发送确认过的文字。Mac 上粘贴图片支持不超过 12 MB 的 PNG 和 JPEG。超过 12 MB 的框选截图仅使用本机识别的文字。复制前建议对照原图检查上下标、符号和合并单元格。

## 箱子

在桌面版的笔记编辑框内，按 `Ctrl + S` 或 `⌘ S` 保存。编辑期间，主程序会在内存中暂存当前笔记。Mac 的网页进程重载后会尝试恢复，Windows 若遇到渲染进程中断，可按提示导出草稿。大笔记连续输入时约每 250 毫秒暂存一次。退出、断电或主程序崩溃后无法靠此功能恢复，请及时保存。

- 点“存到箱子”，选择目的地，可修改标题和标签。每次创建独立的 UTF-8 Markdown 文件，含标题、时间、动作、标签及正文。同名收藏自动加序号。问答按所选的一轮保存原文、问题和回答。
- Windows、安卓和网页使用应用内箱子，可新建、导入和导出 UTF-8 Markdown 笔记，单篇最多 2 MiB。导入会创建副本。清除本机数据、卸载或换设备前请先导出重要笔记。安卓能尝试恢复未保存的笔记草稿，不能保证进程被突然回收前的最后一次输入已暂存。
- macOS 箱子只处理所选目录第一层的普通、非隐藏 `.md` 文件。单个文件最多 2 MB，跳过链接。支持常用 Markdown 结构，原始 HTML 和远程图片不会执行或加载。超长笔记以纯文本预览。
- macOS 保存已有笔记会保留 Finder 标签和原有读写权限。编辑期间如果文件在外部被改名、删除或覆盖，保存会提示冲突并保留草稿。外部改写即使保持文件大小和修改时间一致，也会比较正文内容。
- 点「另存副本」可将完整草稿保存为新文件，包括原有的 Markdown 文件头。同名文件不会被覆盖。确认「放弃修改」后会重新读取磁盘上的内容，旧路径无法读取时返回列表。
- 在 Mac 上解除关联会保留文件。**确认删除会直接从磁盘移除文件**。若目录由 iCloud 或其他软件同步，变动也可能同步到其他设备。

## 记忆

在主导航选择「记忆」，切换类型后点「新增记忆」。可按内容或适用范围搜索，逐条编辑、启停或删除。编辑时切换「记忆类型」即可移动条目。

| 类型 | 用途 | 保留时间 |
| --- | --- | --- |
| 短期记忆 | 当前任务的背景和临时要求 | 仅本次运行，退出 toe-AI 后清除。Mac 仅关闭主窗口仍保留。 |
| 个性记忆 | 常用语气、措辞、格式等偏好 | 保存在本机。旧版偏好自动归入此类。 |
| 长期记忆 | 长期使用的事实、项目背景或术语 | 保存在本机，直到删除或改为短期记忆。 |

在改写或问答结果旁点「记住偏好」，可让本机模型从反馈或示例中提炼偏好，也可手动填写。默认选中个性记忆，点「确认保存」后才写入。

在「设置 → 微动作」中编辑动作，在「使用记忆」下勾选短期记忆、个性记忆或长期记忆，支持多选。全部取消后，该动作不读取任何记忆。点「保存动作」后生效。新建动作默认全不选，内置动作中仅润色改写默认全选。旧版开启记忆的动作沿用全选，关闭的沿用全不选。

动作只读取已勾选类型中启用的条目，先取所选范围，再补充通用记忆。邮件礼貌版优先读取邮件记忆。同一范围内优先使用短期记忆，再按最近修改顺序使用个性和长期记忆。三类合计最多 300 条，每条最多 200 个 UTF-16 码元，单次附带的记忆含类型标识最多 800 个码元。

## 数据流向

本地模式限制为回环地址，拒绝 HTTP 重定向，连接失败不会自动切换云端。仍需确认所选本机服务和模型本身的上游配置。只有“公式与表格”的原图模式会把图片交给本机模型。原图不会写入历史记录或箱子。箱子条目问答和偏好提炼始终走本机服务。

云端操作发送前展示渠道、目标地址、模型和完整消息，包括实际使用的记忆与对话上下文。内容改变后需重新预览。各端分别管理凭据，原生客户端没有将已保存 Key 读回前端的接口。macOS 主动导入 CC Switch 后，该应用会收到一份密钥。工作台的本次记录最多 30 条。未存入箱子的记录和对话仅驻留内存。

| 平台 | API Key | 本机数据 |
| --- | --- | --- |
| macOS | 系统钥匙串 | 本机偏好、应用支持目录和自己选择的 Markdown 目录 |
| Windows | 当前账户的 DPAPI 加密保护 | 独立 WebView2 的 IndexedDB |
| Android | 由 Android Keystore 保护的密钥加密 | 应用私有 WebView 的 IndexedDB |
| 网页 | 仅当前标签页内存，刷新后重填 | 浏览器按来源隔离的 IndexedDB |

应用内笔记没有另外加密。网页需要允许浏览器存储，直连的 API 需要允许网页来源跨域访问。使用本机启动器转发时只访问启动器指定的回环模型服务。

macOS 的模型选项和动作保存在本机偏好设置。`~/Library/Application Support/ToE/` 下的 `vaults.json` 保存授权书签，`memories.json` 保存个性记忆和长期记忆。短期记忆仅驻留内存。Markdown 正文保存在自己选择的目录。

## 开发和验证

`npm run dev` 在独立的本机来源启动开发版，可直接连接允许跨域访问的服务并操作该来源的真实数据。`npm run build:web` 同时生成供 macOS 使用的 `dist/` 和供 Windows、安卓及网页使用的 `dist-portable/`。macOS 宿主使用 Swift、AppKit 和 WKWebView，共用界面使用 Preact 和 TypeScript，界面控件图标来自 Lucide。应用图标的[原图](native/Resources/toe-AI.png)用于生成程序坞图标，[工作台图标](src/ui/logo.png)使用同一图标集中的 128 像素版本。

| 模块 | 代码入口 |
| --- | --- |
| 工作台、导航和本次记录 | [App.tsx](src/ui/App.tsx)、[Workbench.tsx](src/ui/Workbench.tsx) |
| 动作定义与执行 | [Actions.json](native/Resources/Actions.json)、[Actions.swift](native/Core/Actions.swift)、[动作管理](src/actions) |
| 问答和模型请求 | [问答](src/ask)、[Question.swift](native/Core/Question.swift)、[Translator.swift](native/Core/Translator.swift) |
| 模型管理与中转 | [模型界面](src/models)、[渠道](native/Core/ModelChannels.swift)、[工具](native/App/ModelTools.swift)、[独立服务](relay) |
| 文件夹和记忆 | [箱子](src/vault)、[VaultStore.swift](native/Core/VaultStore.swift)、[MemoryStore.swift](native/Core/MemoryStore.swift) |
| 通用平台服务 | [模型、流式请求、存储与设备通信](src/portable)、[网页](web)、[Windows](windows)、[安卓](android) |
| macOS 取文和通信 | [Capture](native/Capture)、[Overlay.swift](native/App/Overlay.swift)、[bridge.ts](src/bridge.ts)、[WebWindow.swift](native/App/WebWindow.swift) |

`npm test` 运行 macOS 核心回归，`npm run test:portable` 检查跨端协议，`npm run test:browser` 使用本机无头 Google Chrome 运行界面回归。各平台验收和限制见[测试说明](docs/testing.md)。

## 开源许可

项目采用 [MIT 许可](LICENSE)。v0.1 使用了 Flow Translate 的部分响应解析及多屏定位代码，保留[原始 MIT 声明](native/Vendor/FlowTranslate.LICENSE)。打包时应用内包含这些声明和前端运行时依赖许可证。详见[八个相关开源项目的复用调研](docs/reuse.md)。
