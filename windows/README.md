# toe-AI · Windows 桌面版

在 Windows 设备上选择与处理器对应的 x64 或 ARM64 压缩包，完整解压后打开 `toe-AI.exe`。程序内嵌工作台和 .NET 运行时，不需要另装 Node.js、.NET 或在本机启动网页服务器。请使用受支持的 Windows 11 和 [Microsoft Edge WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。程序不会自行安装运行时。

当前打包脚本生成未签名的压缩包。请从可信来源获取文件，核对发布者提供的 SHA-256，并遵守设备的应用控制策略。随包附有 [使用说明](使用说明.txt) 和第三方许可。

## 日常使用

- 在「模型」里添加本机或云端渠道。使用本机模型时，先启动 LM Studio、Ollama 等兼容 OpenAI Chat 的服务。地址示例为 `http://127.0.0.1:1234/v1`。
- 选中其他应用中的文字后按 Ctrl + Alt + D。toe-AI 只通过 UI Automation 获取选区，不模拟复制。取词期间请保持原窗口、输入框和选区不变。检测到改选、密码框或焦点变化时会停止取词。
- 等待两秒仍无响应时，可在另一个输入框或应用重新划词，超时的选区不会补发。同一控件的上次读取未结束时不会重复调用。如果两次读取都未返回，或应用不提供选区，可先手动粘贴。控件恢复响应后可重新取词。
- 按 Ctrl + Alt + S 拖动框选，松开鼠标完成。Esc 或右键取消。拖动中失去鼠标捕获、更改显示器布局，或截图时检测到切窗和遮挡变化，都会取消本次框选。仅在完成框选后读取所选区域像素。遮挡检查比较选区内 25 个位置的顶层窗口，可能漏掉很小的浮窗或同一窗口内的内容更新。请在执行前核对预览。也可在「公式与表格」中选择或粘贴 PNG、JPEG、WebP 图片，最大 12 MiB。
- 分享内容先在工作台预览，确认后再执行。原图只允许发送给本机视觉模型。此版本未集成 Windows 系统 OCR。
- 正在修改设置时收到的选区和截图会在内存排队，最多 5 项，其中图片最多 2 张。保存设置或把修改改回原值后，会按接收顺序显示预览。保存失败时可继续修改，取消替换会留在原页面。退出会丢弃尚未处理的分享。
- 左键点击通知区域中的 toe-AI 图标可恢复主窗口。右键菜单支持隐藏到托盘、调整缩放、设置或暂停快捷键、退出。不可注册的快捷键会在菜单中标明。关闭主窗口会退出程序，尚未保存编辑时会询问是否放弃。
- 工作台就绪后才会注册全局快捷键。工作台发生终止性故障时立即释放按键，暂停托盘中的截图、改键和缩放操作，保留打开窗口及退出。临时停用不会改动原来的暂停或按键设置。
- 已有快捷键设置损坏或暂时无法读取时，程序会暂停全局快捷键并提示核对。可先关闭占用设置文件的程序再重启 toe-AI，或在托盘菜单中选好按键，点击“恢复全局快捷键”。
- 在「箱子」中导入或另存 UTF-8 编码的 `.md`、`.markdown` 文档，最大 2 MiB。导入会创建独立副本，原文件的后续修改不会自动同步。
- 编辑文档时，桌面程序只在内存中接收最近一份合规草稿。若 WebView2 渲染进程退出且窗口仍在，可点「导出暂存草稿…」另存为 `文档名-草稿.md`。导出前不会自动写入磁盘。草稿可能缺少最后几次输入，正常保存、放弃或退出会清除，无法应对整个程序崩溃和断电。
- 首次启动提示缺少 WebView2 时，可复制窗口中显示的微软网址，在浏览器中安装相应架构的 Evergreen Runtime。安装后点「重试」，若窗口没有该按钮，请重新打开 toe-AI。程序不主动联网下载安装包。
- 已由管理员部署微软固定版 WebView2 时，程序和完整自检都会将进程中明确设置的 `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` 传给 WebView2。如果固定版不可用，请核对版本、架构和目录权限。一般用户可保留默认设置，使用系统安装的 Evergreen Runtime。程序不会扫描解压目录寻找浏览器。
- 原生窗口从已安装字体中优先选择微软雅黑等中文字体，找不到时沿用系统默认字体。压缩包不附带字体。若界面中文显示成方框，请检查系统的中文字体支持。

## 本机数据与连接

| 内容 | 保存位置 |
| --- | --- |
| 长期记忆、个性记忆、渠道信息、设置、动作和文档 | `%LOCALAPPDATA%\snug\WebView2` 下专用配置的 IndexedDB |
| 模型凭据 | `%LOCALAPPDATA%\snug\keys`，使用当前 Windows 账户的 DPAPI 加密，并绑定账户标识、模型地址和协议 |
| 快捷键 | `%LOCALAPPDATA%\snug\shortcuts.json` |

工作台历史、对话、使用记录和短期记忆仅保留在本次运行的内存中。工作台的本机数据库没有额外加密。更新程序时请先保存文档并退出，再替换解压后的文件。删除程序文件不会删除上表中的数据。手动清理本机数据前，请先导出需要保留的文档。

工作台只从程序内嵌资源加载。WebView2 拦截资源请求并仅允许专用主页作为消息来源。主机阻止导航、弹窗、下载、外部协议、浏览器权限和脚本直接联网。模型请求走原生 HTTP 客户端，只支持 HTTPS 或回环 HTTP，禁用代理、Cookie 和自动重定向。密钥一经保存，前端只能引用其账户标识。服务商始终能收到用户为该渠道提供的密钥，请仔细检查地址。

建立连接最多等待 20 秒。已验证的本机回环渠道通过 `/chat/completions` 或 `/completions` 生成内容时，每次请求最长 600 秒。90 秒内没有收到响应头，或响应后连续 90 秒没有收到有效数据，会提前停止。SSE 注释、心跳及空白不会延长等待。云端请求和 GET 查询的原生上限仍为 180 秒，工作台对查询另设 15 秒时限。每次响应解压后最多 8 MiB，具体接口还可能有更小的内容限制。点击停止或退出会取消正在进行的请求。

## 从源码构建

需要 Node.js 22.12 或更新版本和 [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0)。为让 NuGet 依赖与 SDK [保持一致](https://learn.microsoft.com/en-us/dotnet/core/tools/global-json#rollforward)，`windows/global.json` 固定 SDK 版本 10.0.405。首次构建需要访问 npm 与 NuGet。支持从 Windows、macOS 或 Linux 交叉发布。

在仓库根目录执行以下命令。

```sh
npm ci
dotnet --version
dotnet run --project windows/tests/Snug.Tests.csproj -c Release
dotnet run --project windows/tests/webview/Snug.WebView.Tests.csproj -c Release
node windows/tests/device.mjs
npm run build:windows
```

如只需要一个架构，请用下面的命令替代最后一步。将 `x64` 改为 `arm64` 可单独构建 ARM64。

```sh
npm run build:windows -- x64
```

如 SDK 解压到自定义目录，先在当前终端设置 PATH。下面以项目私有缓存目录为例。使用系统安装的 SDK 时可以跳过。

```sh
export DOTNET_ROOT="$PWD/.build/windows/dotnet"
export PATH="$DOTNET_ROOT:$PATH"
export DOTNET_CLI_HOME="$PWD/.build/windows/cli"
export NUGET_PACKAGES="$PWD/.build/windows/nuget"
export NUGET_HTTP_CACHE_PATH="$PWD/.build/windows/nuget-http"
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_GENERATE_ASPNET_CERTIFICATE=false
```

```powershell
$env:DOTNET_ROOT = Join-Path $PWD '.build\windows\dotnet'
$env:Path = "$env:DOTNET_ROOT;$env:Path"
```

最终文件位于 `build/windows/toe-AI-<版本>-windows-<架构>.zip`，旁边是对应的 `.zip.sha256`。编译中间文件位于 `.build/windows/`。构建会比对内嵌资源的完整文件内容，检查 Windows GUI 可执行文件的架构、WebView2 加载器、.NET 组件和压缩包回读结果。跨平台测试会在 `127.0.0.1` 随机端口短暂运行模拟服务，覆盖真实 HTTP 重定向、SSE 增量与取消。测试使用临时凭据和数据，不连接模型供应商。

`Snug.WebView.Tests` 检查内嵌资源、页面导航和消息到达的不同顺序，以及启动失败时的诊断分类。`node windows/tests/device.mjs` 通过进程管道替代 WebView2 的消息传输，使用项目中的 TypeScript 客户端和 C# 桥接代码，覆盖四种模型协议、模板回退、密钥绑定、文档和图片操作。这两项均不启动 WebView2。

## 本机压缩包回归

仅对自行构建并信任的程序运行以下测试。请把路径替换为本机实际包名。测试会在独立配置中启动启用浏览器沙盒的无头 Google Chrome，使用本机随机回环端口和模拟数据，不使用现有浏览器资料或模型渠道。在限制浏览器启动的环境中请先取得授权。

```sh
node windows/tests/packaged.mjs build/windows/toe-AI-0.6.3-windows-x64.zip
```

测试从 ZIP 内的 EXE 提取并执行对应架构的 C# 程序集，加载其中的工作台、资源和内容安全策略。会检查长文分段、划词和图片消息、模拟渠道流式请求和停止、文档保存、断开后的手动草稿导出。添加 `--screens` 可在 `.build/windows/screens` 保存测试页面截图。需要对应架构的 .NET 10，必要时将 `SNUG_DOTNET_X64` 或 `SNUG_DOTNET_ARM64` 设为本机该架构的 dotnet 可执行文件路径。

此测试使用 Chrome 和进程管道模拟 WebView2 消息传递，在内存里模拟系统密钥和剪贴板，并用临时文件替代系统选取对话框。文件编解码及读写、应用桥、网络处理和渲染页面均来自压缩包。原生窗口、DPAPI 和系统集成需单独验收。

测试还会把[截图热键测试](tests/hotkeys/README.md)在 100% 缩放下产生的[合成样图](tests/hotkeys/capture.png)送入包内的 `Bridge.ShareImage`。它核对接收预览和工作台的尺寸、PNG 内容与 36,864 个解码像素，并确认点击执行前没有模型请求，执行后本机模拟服务只收到一次原图。样图仅编入测试程序。

### 可选的本机模型回归

先准备好测试宿主的依赖和对应架构的 .NET 10，在 LM Studio 手动加载一个本机模型并开启无需密钥的本机 API 服务。模型 ID 必须与当前已加载模型一致。以下命令中的 `your-local-model-id` 需替换为实际值。此模式以 `--no-restore` 构建测试宿主，首次运行请先完成上面的常规回归。它会启动启用沙盒的无头 Google Chrome，请遵守本机浏览器启动规则。

```sh
TOE_TEST_URL=http://127.0.0.1:1234/v1 \
TOE_TEST_MODEL=your-local-model-id \
node windows/tests/packaged.mjs --local-model --screens build/windows/toe-AI-0.6.3-windows-x64.zip
```

只有显式指定 `--local-model` 时才会使用这两个环境变量。地址必须完整匹配 `http://127.0.0.1:1234/v1`。测试使用独立的空白配置和固定样本，跳过模型自动发现，不读取用户密钥。通过包内的 C# 客户端访问本机 `/chat/completions`。仅 Muse Glimmer 1.5 出现兼容问题时允许同一地址的 `/completions` 重试。检查英译中、中译英、两轮问答、SSE 增量和第二轮的对话上下文。可以传入多个可信 ZIP 逐个运行，删除 `--screens` 即可跳过截图。

## Windows 实机验收

核对整个 ZIP 的来源与 SHA-256，完整解压到新目录。在对应架构的 Windows 设备上，用 PowerShell 5.1 或更高版本进入解压目录。脚本核对同包 EXE 的摘要，按阶段显示结果、退出码和处理建议。

```powershell
.\Test-toe-AI.ps1
.\Test-toe-AI.ps1 -IncludeWindow
.\Test-toe-AI.ps1 -IncludeWebView
```

第一条命令依次运行 `toe-AI.exe --self-test-core` 和 `toe-AI.exe --self-test-dpapi`，使用临时样本验证内嵌资源、模拟模型、文档、草稿、关闭保护、快捷键与 DPI 逻辑以及当前账户的 DPAPI。无需 WebView2，不显示窗口。

第二条命令额外运行 `--self-test-window`，在已登录的桌面会话中使用离屏 WinForms 窗口，检查安装指引、导出按钮和取消关闭。即使没有 WebView2 也可以执行。

第三条命令包含前两项，另用 `--self-test` 运行独立的隐藏窗口，检查 WebView2、桥接双向通信、localStorage、IndexedDB、关闭保护和文字、图片接收。所有检查均不注册全局快捷键、不显示托盘、不读取用户文档。退出码 0 表示所选项目通过。设备策略限制脚本时，请遵守该策略。

WebView2 控件初始化和工作台加载各限时 45 秒。正常打开时，工作台还须在加载时限内发出就绪信号。完整自检在加载成功后另有 30 秒检查存储和桌面交互。PowerShell 为完整自检进程预留启动和清理时间，最多等 150 秒，其他单项各等 90 秒。

完整自检要求使用独立的 WebView2 临时目录。如果进程设置了 `WEBVIEW2_USER_DATA_FOLDER`，或实际配置目录与自检目录不一致，将停止测试并返回 70。请核对设备策略和临时目录权限，保留已有资料。测试本身通过但临时文件未能清理时返回 28。正常启动沿用原有配置。

正常打开程序时，如遇工作台启动错误，可在窗口标题栏查看诊断码。下表中的相同代码也适用于自检。反馈问题只需提供操作、系统架构和诊断码，请勿附上密钥或私人文档。

专用离线虚拟机可以另行运行[实际 Windows 桌面验收](tests/desktop/README.md)和[划词与框选独立测试](tests/capture/README.md)。前者启动解压后的正式程序并触发系统热键，后者独立测试取词和选区控件。没有 WebView2 时，可在隔离虚拟屏幕上分别核对[划词热键、焦点及密码保护](tests/selection/README.md)和[截图热键、PNG 像素及取消操作](tests/hotkeys/README.md)。测试工具都不放入用户发行包。

| 非零退出码 | 检查位置 |
| --- | --- |
| 1、2 | 桌面程序启动异常或提前退出 |
| 10、11、12 | WebView2 运行时、浏览器设置或页面加载 |
| 13 | 当前账户的密钥保护 |
| 14、15 | 浏览器脚本执行或原生消息往返 |
| 16 | 安全上下文与本机存储 |
| 17、18 | 工作台渲染或前端 ready 事件 |
| 20–23、28 | 临时目录、内嵌资源、原生桥、模拟服务与清理 |
| 24、34–36 | Markdown 创建、覆盖、导入与正文核对 |
| 25–27 | 关闭保护、快捷键设置、选区与 DPI 计算 |
| 30–33、37 | 编辑状态、关闭保护、取词、图片预览与草稿恢复 |
| 40–43 | DPAPI 加密、读取、地址绑定与删除 |
| 50–53 | 隐藏 WinForms 窗口、安装提示、导出入口与取消关闭 |
| 60–64 | 系统、文件摘要、进程启动、超时或参数错误 |
| 65 | PowerShell 无法创建本次检查的完成信号，或进程返回 0 却没有确认完成 |
| 70、71 | 配置目录或应用权限、WebView2 本机加载器 |
| 72、73 | WebView2 环境、窗口控件初始化 |
| 74、75 | 浏览器进程或通信中断、渲染进程退出 |
| 76、77 | 主页或脚本等内嵌资源缺失、首次加载中断或取消 |

[Windows 工作流](../.github/workflows/windows.yml) 只接受手动触发。本机验证不需要它。两种架构都应在对应设备上补做以下人工验收。

1. 断网启动，确认中文工作台可用。保存文档、退出、重开，确认内容仍在。编辑后尝试关闭，检查取消退出能保留草稿。
2. 连接本机测试渠道，在生成中途点击停止。确认可发起第二次请求。切换到云端渠道时检查图片动作会提示使用本机模型。
3. 在记事本选中一段中文和 emoji，验证快捷键只取得选区。无选区、密码框或不支持 UI Automation 的应用应安全失败。验证原先的剪贴板内容未被替换。
   - 在工作台保留一段原文，进入「设置 → 模型设置」，修改模型名称但先不保存。在其他窗口依次取词和框选，确认设置页提示有暂存的分享。保存或撤回设置修改后打开第一条，再取消替换，确认第二条图片预览能打开。关闭预览，当前页、工作台原文和活动渠道都应符合预期，未触发模型执行。
4. 在不同缩放比例的显示器上测试框选、取消、粘贴和选图。检查工作台预览，确认执行前不向模型发送原图。
5. 验证快捷键冲突提示、改键、暂停与重启恢复。测试托盘隐藏、再次启动唤起同一窗口、跨屏移动和窗口缩放。
6. 导入含 BOM 的 UTF-8 Markdown 文档，再导出到新文件，核对内容。测试取消保存、拒绝覆盖与大文件提示。
