# toe-AI 0.6.3 验收说明

首次在源码根目录用 Node.js 22.12 或更新版本执行 `npm ci`。常规回归使用临时存储、固定示例和本机模拟模型。需要真实设备或服务的检查单独列出。

## 0.6.3 桌面包

桌面合集包括 Windows x64、Windows ARM64 和 macOS 通用包。安卓和网页单独发布。核对各端启动后的应用名称、主界面和下载文件名，均应显示 `toe-AI`。

1. 在 Mac 上执行 `npm run package:macos:universal`。工具会从临时签名的压缩包中重新解压应用，检查两套架构的签名、资源和本机运行结果，原来的 `build/toe-AI.app` 保持不变。
2. 在安装了 .NET 10 SDK 的开发机执行 `npm run build:windows`。脚本使用独立的 `.build/windows/ui/`。单一架构可以运行 `npm run build:windows -- x64` 或 `npm run build:windows -- arm64`。
3. 三个压缩包都位于同一份 `build/` 下时，执行 `npm run package:desktop`。工具检查版本、摘要、CPU 架构、许可和自检脚本，再把原包放入桌面合集。运行 `cd build` 后，可用 `shasum -a 256 -c toe-AI-0.6.3-desktop-SHA256SUMS` 核验三份原包。
4. 从实际交付的 ZIP 再运行一次。Mac 使用 `./toe-AI.app/Contents/MacOS/toe-AI --self-test`。Windows 在设备策略允许时运行 `.\Test-toe-AI.ps1 -IncludeWebView`，分步说明见 [Windows 实机验收](../windows/README.md#windows-实机验收)。

Windows 启动、划词和截图分三层检查。

1. 运行 `dotnet run --project windows/tests/webview/Snug.WebView.Tests.csproj -c Release`，检查内嵌资源、加载顺序、失败分类、过期回调及自检目录隔离。
2. 在隔离的离线桌面用[合成选区测试](../windows/tests/capture/README.md)逐像素检查框选结果，区分有效选区、空选区、密码框和过期焦点。再用[取词热键](../windows/tests/selection/README.md)及[截图热键](../windows/tests/hotkeys/README.md)分别验证快捷键投递、交付内容和焦点去向。缺少正向取词对照时，空选区不能记为通过。
3. 在独立的断网 Windows 虚拟机用[桌面测试](../windows/tests/desktop/README.md)启动发行包，核对全局快捷键、实际 WebView2 接收预览、取消行为和正常退出。以上测试工具均不包含在发行包内。

在同一版本源码目录运行 `npm run package:desktop -- --verify` 可以只读复核整个交付目录。它会核对外包、三个内包和各自的摘要，检查 CPU 架构、使用说明、PowerShell 自检脚本与 EXE 的对应关系。它不会执行压缩包中的程序。来源可信性仍需通过独立渠道核对。

要检查打包过程对异常的处理，可运行 `python3 tests/desktop-package.py`。脚本在带中文和空格的临时目录中重新组装合集，检查错误摘要、架构错放、脚本变更、混入额外文件和越界路径会被拒绝，以及打包失败后旧合集仍然完好。

Mac 自检用临时目录和独立偏好，不显示窗口。模型响应在进程内模拟，包含实际打包的页面、Swift 通信、8,493 字符分段、后段翻译和流式收尾。退出码 0 表示通过，20 代表初始化失败，21 代表页面资源，22 代表分段，23 代表流式请求，24 代表窗口可见性或调用计数异常，25 代表自检总超时。

用本机无头 Google Chrome 检查较长输入和编辑恢复时，先在隔离的源码目录构建 `npm run build:portable`，再运行 `node tests/device-ui.mjs windows`。它覆盖 6 种窗口尺寸、2 MiB 草稿、保存与撤销、使用模拟时钟推进到 240 秒后收尾，以及超过 600 秒时取消。Windows C# 测试另外检查 90 秒无数据超时、连接释放和正常取消。

要从已打包的 Windows EXE 加载页面和 C# 服务，可按[压缩包回归](../windows/README.md#本机压缩包回归)的步骤启动独立无头 Chrome。默认使用本机模拟服务。[本机模型回归](../windows/README.md#可选的本机模型回归)另需提前加载模型，检查双向翻译、连续问答、流式完成事件和第二轮发送的前文。

## 网页和共用平台

```sh
npm run build:web
npm run test:portable
npm run test:relay
node tests/browser.mjs
node scripts/package-web.mjs
node tests/web-package.mjs
```

- `build:web` 会检查 TypeScript，并生成 macOS 的 `dist/` 与其他三端的 `dist-portable/`。只构建后者可运行 `npm run build:portable`。
- [协议回归](../tests/portable.mjs)检查四种协议、分片换行、长行、隐藏思考内容、服务回显密钥、半途断开、固定本机转发、请求头和中转跨域来源限制。测试只监听回环地址。
- [浏览器测试](../tests/browser.mjs)需要已安装的 Google Chrome。可用 `SNUG_CHROME_PATH` 指定可执行文件。`npm run test:browser` 先构建再启动同一套测试。使用隔离资料、无头模式和 Chrome 沙盒。模拟云端请求只使用保留的 `.invalid` 域名和临时密钥，不访问真实云端服务。
- 浏览器覆盖 7 种视口、6 个主页面、长文边界、图片、会话切换、取消、记忆、两窗口保存冲突、预览期间另一标签页变更记忆或渠道后阻止发送、离线重开、静态子目录部署、断网新建与保存笔记、四种云端协议和密钥刷新。模拟 Windows 和 Android 桥接还会验证分享队列、替换确认、使用凭据句柄、导出及移除。Android 模式额外检查返回和草稿恢复。模拟桥接无法验证真实设备的窗口、密钥保护、系统分享或文件选择器。
- [独立压缩包测试](../tests/web-package.mjs)核对 SHA-256，在临时目录解压网页包，用默认、纯静态和指定端口的本机模型配置启动，逐个核对服务返回的资源。不会实际请求这些模型。
- 如仅复测一组浏览器场景，可在构建后运行 `node tests/browser.mjs auth`。其他分组为 `local`、`cloud`、`static`、`android`、`windows`、`layout`。

### 用已加载的本机模型验证网页

先启动自己的本机 OpenAI 兼容服务，确认模型为真正的本机模型，再将下面的 ID 换成已加载的模型名称。此步骤会将固定的两组翻译和两次连续提问交给本机模型。脚本会检查返回语言、模型 ID 和追问上下文，译文质量还需人工核对。

```sh
TOE_TEST_URL=http://127.0.0.1:1234/v1 TOE_TEST_MODEL=your-local-model npm run test:browser:model
```

命令后附加 `-- --screens` 时，脚本会使用更长的翻译示例，在 `.build/web/screens/` 保存工作台、问答的桌面与手机宽度截图。只在测试模型上运行，截图可能包含所选的模型名称。

## Windows 和安卓

| 平台 | 构建前回归 | 打包与设备检查 |
| --- | --- | --- |
| Windows | `dotnet run --project windows/tests/Snug.Tests.csproj -c Release`，再执行 `node windows/tests/device.mjs`。检查原生服务与 TypeScript 双向通信。 | `npm run build:windows`。在对应架构的 Windows 设备解压后，按 [Windows 验收流程](../windows/README.md) 运行 `--self-test`，再检查托盘、取词、跨屏截图、文件对话框和快捷键。 |
| Android | 设置下方无界面选项后执行 `bash android/test.sh`。检查服务、文件、凭据、资源和启动脚本。 | `npm run build:android`。检查 APK 签名和前端资源。在专用模拟器按 [Android 说明](../android/README.md) 执行 `bash android/smoke.sh`，另在真机复查分享、旋转、键盘、系统返回和文件选择。 |

```sh
export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:+$JAVA_TOOL_OPTIONS }-Djava.awt.headless=true"
```

项目包含 [网页与 Mac](../.github/workflows/quality.yml)、[Windows](../.github/workflows/windows.yml) 和 [安卓](../.github/workflows/android.yml) 工作流。请以实际运行结果判断 CI 是否通过。工作流不会发布正式版本。

## macOS 回归

需要 macOS 14 或更高版本、Swift 和 macOS SDK。以下命令保留现有应用。桌面、完整问答和选区测试会使用前台窗口，在专门的测试会话中运行。日常无干扰检查可以选择 `test:qa:offline`、`test:models` 和 `test:offline`。

### 不替换应用的回归

```sh
npm run build -- --verify-only
npm test
npm run test:models
npm run test:offline
npm run test:qa:offline
npm run package:macos
```

界面测试会分别编译同一个测试宿主。连续运行时也可在首次前端构建后执行下列命令，复用已编译的宿主。

```sh
bash scripts/build-app.sh --smoke
node --experimental-sqlite tests/model-ui.mjs
node tests/workflows.mjs
node --experimental-strip-types tests/questions.mjs --offline
```

模型和界面测试共用 [本机测试服务](../tests/fixture.mjs)，使用隔离设置、临时文件夹、模拟密钥和本机随机端口。问答使用固定文字。公式转换使用合成图片测试 Vision、图片粘贴和本机模型请求，并用独立剪贴板核对复制内容。测试不需要真实 API Key。窗口快照仅包含应用自身的测试界面。

| 命令 | 主要检查点 |
| --- | --- |
| `build -- --verify-only` | TypeScript、Vite 生产构建、Swift 优化编译和链接。输出为编译检查用的独立二进制，不执行签名或安装。 |
| `test` | 旧版快捷键兼容、快捷键默认值和冲突、输入法与修饰键、跨服务保存和识别开关持久化、地址和密钥隔离、请求取消、拒绝重定向、流式与整包响应、模板错误重试、动作持久化、可逆文本对比、选区保护、中英文 OCR 和空白图片。 |
| `test` 中的文件与记忆用例 | 重新打开授权书签，创建和检索 Markdown，核对保存后返回的正文和版本与磁盘一致，重命名、跨箱移动、删除、解除关联，拒绝重名覆盖、过期版本、越界路径、软链接和硬链接。验证旧偏好与旧记忆开关兼容、微动作八种记忆组合、短期记忆不写入文件、跨类型移动、记忆启停、范围优先级、长度预算、重复项和确认后内容变化。 |
| `test:offline` | 离屏运行工作台，验证应用名称、图标加载、紧凑布局、仅菜单栏偏好、改写对比与还原、公式与表格编辑、LaTeX 和 Markdown 复制、制表符分列、云端仅预览文字、总结、文件读写、长文纯文本预览、放弃修改前的确认、备注与搜索和箱子本机问答。以 8,493 字符的材料检查无丢失分段、自选范围、取消替换、历史恢复、分段独立问答、云端预览失效和未保存关闭提醒。检查「设置 → 微动作」的增删、排序和独立保存，三类记忆的管理、搜索、切换类型、紧凑窗口和云端预览。 |
| `test:qa:offline` | 离屏检查多会话草稿、切换、后台停止与部分回复、429 后重试、重新生成、追问、改名、搜索与删除。 |
| `package:macos` | 另建临时打包目录，生成当前架构的临时签名 ZIP，解压后复检签名及全部网页资源。 |
| `test:qa` | 验证回车不触发发送、多会话草稿和上下文隔离、后台生成、停止与重试、重新生成后追问、重命名、搜索和删除。另验证截图动作条及浮窗、OCR 纠正、输入法组合键、关闭中断、浮窗无法列出个人记忆、云端取消，以及直接保存原文、翻译和问答。 |
| `test:desktop` | 显示工作台，核对关于页与标题栏的名称和图标、窗口拖动、全局快捷键重新注册、按住不重复切换、暂停与恢复、占用时保留原按键、导航和设置菜单无按键绑定、字号、设置、模型列表、翻译、交换语言、本次记录恢复和关闭窗口后继续运行。 |
| `test:selection` | 用独立测试进程中的原生编辑器读取已知选区。没有辅助功能授权时显示 SKIP，不主动申请权限。 |

### 用本机模型检查 Mac 工作台

在 LM Studio 启动本机服务并加载测试模型。将下方的 `your-local-model-id` 换成已加载的本机模型 ID，确认服务无需密钥。第一个命令直接检查 Swift 的中英互译和连续问答，第二个命令在离屏 WKWebView 操作工作台。

```sh
export TOE_TEST_URL=http://127.0.0.1:1234/v1
export TOE_TEST_MODEL=your-local-model-id
npm run test:model
npm run test:model:workspace
```

工作台测试只接受上述回环地址。它发送固定的两段英文，若一秒后仍在生成，就点停止、核对原文和取消记录，再重新翻译。完成后交换原文与译文，从历史恢复，在临时箱子保存 Markdown 并核对文件。工作台截图保存在 `.build/local-translation.png`，显示了等待时长时另存 `.build/local-wait.png`。截图可能包含模型名。固定文本的关键字校验不能替代译文质量评审。

## 模型与中转回归

| 场景 | 验收结果 | 自动化测试 |
| --- | --- | --- |
| 解析配置 | 识别预设、协议、平台地址、环境变量、中文、JSON 和 CC Switch 供应商链接。多组配置、明文云端地址、带凭据或参数的地址需被拒绝。 | [channels.mjs](../tests/channels.mjs) |
| 迁移与凭据 | 保留旧模型、快捷键和密钥引用。同一地址的不同账号隔离，改地址或协议不复用旧 Key。写入钥匙串失败后保持原状态。 | [ModelChecks.swift](../tests/ModelChecks.swift) |
| 模型协议 | 拦截并核对四种协议的请求头、模型发现、翻页、文本生成、流式响应和错误处理。核对四个工具的导入地址、协议与特殊字符。 | [ModelChecks.swift](../tests/ModelChecks.swift) |
| `npm run test:models` | 在离屏 WKWebView 操作页面，测试先填 Key、整段粘贴、刷新、收藏、搜索、问答及工作台切换、取消云端发送和删除。联通真实中转代码与本机模拟上游，确认用户额度从 5 降到 4。检查本机已安装的 CC Switch 签名，测试模式禁止向外传递密钥。 | [model-ui.mjs](../tests/model-ui.mjs)、[ModelSmoke.swift](../tests/ModelSmoke.swift) |
| `npm run test:relay`，也包含在 `npm test` 中 | 使用临时目录和回环端口核对运营命令、四种协议、模型别名、并发额度、限流与撤销。模拟重定向、流中断、超时和错误响应，检查密钥不会出现在记录或错误正文。 | [relay.mjs](../tests/relay.mjs) |

## 文件与浮窗回归

| 场景 | 验收结果 | 自动化测试 |
| --- | --- | --- |
| 更新已有文件 | 保存后 Finder 标签逐字节一致，原权限 `0644` 保留。新建文件为 `0600`，旧版本写入和同名新建失败时原件完好。 | [VaultChecks.swift](../tests/VaultChecks.swift) |
| 外部改名、删除、替换 | 取消放弃时保留草稿。确认放弃时能重新读取或返回列表并切换文件。另存副本保留文件头、正文及换行，遇到重名可重试。 | [OfflineChecks.swift](../tests/OfflineChecks.swift) |
| 浮窗转到工作台 | 工作台有草稿时先确认。取消或关闭主窗口保留双方内容，确认后接收原图和校对结果。 | [SmokeCheck.swift](../tests/SmokeCheck.swift) |
| 恢复校对结果 | 把表格中的 1200 改为 1250，切换公式记录后恢复，再改为 1251。核对本次记录、剪贴板和收藏中的数值与空单元格。同一原文再次转换后仍能恢复上一份校对稿。恢复公式时保留校对内容，不恢复原图。 | [OfflineChecks.swift](../tests/OfflineChecks.swift)、[SmokeCheck.swift](../tests/SmokeCheck.swift) |
| 修改默认译文语言 | 分别保存英文和中文，在工作台验证表格仍为 1250。 | [OfflineChecks.swift](../tests/OfflineChecks.swift) |
| 英文图文混排 | 标题、段落、列表和多个公式块保持 Markdown。单个 LaTeX 分式与制表符表格可直接转换，论文段落走模拟模型并按 Markdown 复制。 | [actions.mjs](../tests/actions.mjs)、[workflows.mjs](../tests/workflows.mjs)、[OfflineChecks.swift](../tests/OfflineChecks.swift) |

## 需要实际环境的检查

- 在专用测试账号验证已开通的国内外模型，确认读取列表、明确选择、实际回答和剩余额度。平台不支持列出模型时，使用高级设置手填模型 ID。真实上游可能收取调用费用。
- 使用可撤销的测试 Key，在「模型 → 工具配置」选择工具并核对目标地址。确认 CC Switch 导入提示中的地址、模型和协议正确，按提示启用本地路由。导入后按需在目标 CLI 验证。自动化测试不写入真实工具配置。
- 在其他应用按默认的 `⌥ ⇧ D`，确认菜单栏变为暂停图标。鼠标划词不弹出动作条，`⌥ D` 和 `⌥ S` 不再取文。重启后仍暂停。再按开关键，核对划词方式与暂停前一致。「仅使用快捷键」模式下也要能切换。改键后验证旧组合已释放。
- 真实模型服务可用时，`npm run test:model` 会把固定的双向翻译和两轮问答样例发送到本机服务。可用 `TOE_TEST_URL` 和 `TOE_TEST_MODEL` 指定地址与模型。模型质量和生成速度需单独评估。
- 在目标 Mac 上验证首次辅助功能与屏幕录制授权、全局快捷键、跨屏框选、系统菜单和文件夹选择器。选中云端配置时，核对地址、内容和偏好再确认发送。模拟测试不会提交真实云端请求。
- 验证正式构建时，`npm run build` 会生成或替换 `build/toe-AI.app`。已有固定签名时使用原身份，`npm run test:signing` 另在临时副本中检查签名连续性。仅需编译检查时使用上面的 `--verify-only`。
