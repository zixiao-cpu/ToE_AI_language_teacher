# ToE · AI Language Teacher

ToE 是一款面向中文使用者的 macOS 英语学习工具。v0.1 先解决阅读时的翻译需求，支持在其他应用里划词、框选屏幕，或直接输入文字。默认使用本机模型，也可以配置云端 OpenAI 兼容服务。

![ToE 通过本机模型翻译英文句子的主窗口](docs/translation.png)

## 快速开始

需要 macOS 14 或更高版本、Apple Command Line Tools（含 Swift 和 macOS SDK）、Node.js 22.12 或更新版本与 npm。首次编译会下载前端依赖。仓库不附带模型权重和 API Key。

```sh
git clone https://github.com/zixiao-cpu/ToE_AI_language_teacher.git
cd ToE_AI_language_teacher
npm ci
npm start
```

`npm start` 构建并打开 `build/ToE.app`。如仅需打包，运行 `npm run build`。首次试用可以用临时签名。长期在本机开发，建议在首次授予系统权限之前配置固定签名。

### 在本机固定开发签名

在项目目录执行一次 `npm run signing:local`，再运行 `npm start`。更新前先从菜单栏退出旧版。之后直接使用 `npm run build` 或 `npm start` 即可。

- 设置命令在登录钥匙串中查找并复用 `ToE Local Development`。首次创建的自签名证书有效期为十年，私钥通过内存管道导入，设为仅签名、不可导出。该命令不修改系统信任或隐私授权。
- 当前项目的 `.toe-signing-identity` 只记录公开证书指纹，Git 已忽略。重新克隆后在新目录运行同一设置命令即可复用本机证书。不要删除钥匙串中的签名身份。
- 证书不可用、签名配置冲突或已签名版本的身份不兼容时，打包会停止并保留原应用。若只丢失了指纹文件，可重新运行设置命令。独立的桌面测试包使用另一个应用标识和临时签名。
- 已有 Apple 开发证书时，可以在尚未配置本地证书的项目中使用 `TOE_SIGN_IDENTITY` 指定证书指纹。以上本机开发包未经 Apple 公证，公开发行需[另行签名和公证](https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-the-mac/)。

### 配置翻译服务

进入「设置 → 翻译服务」，选择一种方式，先点「测试连接」，成功后点「保存设置」。测试会向所选服务发送一句固定的英文短句，云端服务可能计费。

| 服务 | 如何准备 |
| --- | --- |
| [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) | 下载对话模型，在 Developer 中启动本地服务器。默认地址为 `http://127.0.0.1:1234/v1`。 |
| [Ollama](https://docs.ollama.com/api/openai-compatibility) | 下载并启动本机模型，选择 Ollama 预设。默认地址为 `http://127.0.0.1:11434/v1`。 |
| 自定义本机服务 | 填写 OpenAI 兼容接口地址。只允许 `localhost`、`127.0.0.1` 和 `[::1]`。 |
| 云端 API | 选择 OpenAI、DeepSeek 或自定义 HTTPS 地址，填写服务商提供的模型 ID 和 API Key。仅支持 Chat Completions 协议。 |

本地可点击「读取本地模型」选择模型。留空时，ToE 通过 `GET /v1/models` 选择第一个候选，跳过常见嵌入、重排和云端模型名。服务不支持列出模型时，请手动填写 ID。首次加载模型可能较慢。

在本机使用 Muse Glimmer 1.5 时，如果模型服务明确报告 Jinja 对话模板解析失败且尚未输出译文，ToE 会用同一服务、同一模型的[文本补全接口](https://lmstudio.ai/docs/developer/openai-compat/completions)重试一次。其他模型和云端服务不会触发此重试。遇到模板错误时，也可以在设置中手动选择其他对话模型并测试连接。

### 翻译和系统权限

| 操作 | 用法 |
| --- | --- |
| 主窗口翻译 | 输入或粘贴文字，选择目标语言，按 `⌘ Enter`。支持流式输出和中途停止。单次限 8,000 个 UTF-16 码元。 |
| 鼠标划词 | 在其他应用拖选文字或双击单词，点击旁边的翻译按钮。本地模式还可开启自动翻译。 |
| 快捷键划词 | 保持原应用在前台，选中文字后按 `⌥ D`。部分应用未提供系统选区接口，可改用截图翻译。 |
| 截图翻译 | 按 `⌥ S` 或点击「截图翻译」后框选。按 Esc 取消。 |
| 浮窗切换语言 | 点击「译成英文」或「译成中文」会重新翻译原文，仅对本次浮窗生效。 |
| 后台使用 | 关闭主窗口后菜单栏仍可使用。菜单栏可暂停鼠标划词、打开窗口或退出。快捷键冲突时会在菜单中提示。 |

在「设置 → 系统权限」分别开启辅助功能和屏幕录制。只用主窗口输入翻译时不需要这两项权限。首次从临时签名切到固定签名时，macOS 可能需要重新授权。之后每次打包会双向校验新旧版本的[签名身份](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements/)。系统仍可按隐私策略要求再次确认。安全输入框、部分密码管理器和受保护画面不适合取词。

## 数据如何处理

- 本地模式只请求回环地址，不跟随重定向，连接失败不会改用云端。若本机服务本身代理远程模型，仍可能联网。需要完全离线时，请确认模型已下载，禁用服务的云端转发并断网验证。[Ollama 纯本地模式](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)
- 划词不模拟复制。截图仅由系统交互式框选触发，临时文件放在独立私有目录，读取后清理。Apple Vision 在本机识别中英文，翻译服务只收到文字。
- 云端模式需要主动触发翻译，不允许自动发送每次选区。Key 保存到 macOS 钥匙串，并与服务地址绑定。翻译服务自身的日志和留存策略由服务商管理。
- 本次记录仅包含主窗口完成的最近 30 条翻译，保存在内存中，退出后清除。关闭窗口不会退出应用。

## 修改前端

```sh
npm run dev
```

用浏览器打开终端显示的本机地址即可热更新预览。预览支持修改布局和临时切换设置，不连接模型、不保存密钥，也不能调用桌面截图等系统功能。要联调原生功能，请先退出正在运行的旧版本，再运行 `npm start`。

| 想修改的部分 | 入口 |
| --- | --- |
| 导航、主窗口、本次记录 | [src/ui/App.tsx](src/ui/App.tsx) |
| 双栏翻译、语言、输入操作 | [src/ui/Translator.tsx](src/ui/Translator.tsx) |
| 服务、模型和权限设置 | [src/ui/Preferences.tsx](src/ui/Preferences.tsx) |
| 色彩、布局、尺寸 | [src/ui/styles.css](src/ui/styles.css) |
| 前端与宿主通信 | [src/bridge.ts](src/bridge.ts) 和 [WebWindow.swift](native/App/WebWindow.swift) |
| 原生划词浮窗 | [Overlay.swift](native/App/Overlay.swift) |
| 取词与 OCR、模型请求 | [native/Capture](native/Capture) 和 [native/Core](native/Core) |

当前桌面宿主使用 Swift、AppKit 和 WKWebView。React + TypeScript 界面独立于具体宿主，其他平台仍需实现相应的系统接口。

## 验证

`npm test` 运行 TypeScript 检查、Swift 核心测试、本机模拟接口、合成中英文图片 OCR 和空白图片检查。无需真实 API Key。

需要时可额外运行下列 macOS 集成测试。界面测试会打开独立测试窗口并调用本机模型。划词测试只读取测试程序创建的编辑器，在没有辅助功能权限时跳过。

```sh
npm run test:desktop
npm run test:selection
```

`TOE_TEST_URL` 和 `TOE_TEST_MODEL` 可以指定测试使用的本机服务和模型。详细验收范围见[测试说明](docs/testing.md)。

## 开源与后续

项目采用 [MIT 许可](LICENSE)。v0.1 使用了 Flow Translate 的部分响应解析及多屏定位代码，保留[原始 MIT 声明](native/Vendor/FlowTranslate.LICENSE)。打包时应用内包含这些声明和前端运行时依赖许可证。详见[八个相关开源项目的复用调研](docs/reuse.md)。

后续版本再引入生词与原句收藏、间隔复习、水平评估、分级阅读和口语练习。
