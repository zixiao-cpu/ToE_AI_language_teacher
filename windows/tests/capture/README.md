# Windows 划词与框选回归

此工具直接编译应用的 SelectionReader、RegionPicker 和相关核心类，不依赖 WebView2 或正式应用。它会在测试桌面显示合成控件和框选层。只允许在一次性的离线虚拟机或下述隔离容器中运行。不要使用个人桌面、个人 Wine 前缀或宿主显示服务。

## 构建

在仓库根目录用项目指定的 .NET SDK 发布测试工具。只需目标架构时，可单独执行对应命令。

~~~sh
dotnet publish windows/tests/capture/Snug.CaptureProbe.csproj -c Release -r win-arm64
dotnet publish windows/tests/capture/Snug.CaptureProbe.csproj -c Release -r win-x64
~~~

独立程序位于 `.build/windows-capture-probe/win-arm64/` 或 `.build/windows-capture-probe/win-x64/`，不会加入应用发行包。

## 一次性 Windows 虚拟机

使用支持的 Windows 11 桌面，断开虚拟机网卡，禁用共享剪贴板和宿主目录挂载。将对应架构的 Snug.CaptureProbe.exe 复制到来宾系统的 C:\lab。使用已登录的交互式会话，测试期间不要操作这个桌面。结果目录必须是本地固定磁盘上尚不存在的新目录，父目录必须存在且不包含链接。

~~~powershell
$env:SNUG_DESKTOP_PROBE = 'DISPOSABLE-OFFLINE-VM'
C:\lab\Snug.CaptureProbe.exe --isolated-vm C:\lab\results
$LASTEXITCODE
Get-Content C:\lab\results\report.json
~~~

程序检查显式参数、环境标记、虚拟机固件、交互会话和网络状态。未能确认的环境会被拒绝。默认使用 RichTextBox。如需与普通 TextBox 控件对照，请另选一个不存在的目录运行。

~~~powershell
C:\lab\Snug.CaptureProbe.exe --isolated-vm C:\lab\results-text --text-box
~~~

## 可选的 Wine 与 Xvfb 验证

只用于以 `--network none` 启动的临时 Docker 容器。容器内须自行启动独立的 Xvfb :96，关闭 X11 TCP 监听，不挂载宿主显示服务、剪贴板、个人文件或已有 Wine 配置。使用临时 Wine 前缀，默认 Z: 映射只应指向容器根目录。探针检查 Wine 导出符号、显示编号和容器标志。除 lo 外的接口必须明确为 down，IPv4 和 IPv6 路由表都不得出现非 lo 路由。将 EXE 复制到容器内的 Wine C:\lab 后执行。

~~~sh
export DISPLAY=:96
export SNUG_DESKTOP_PROBE=DISPOSABLE-OFFLINE-VM
export SNUG_XVFB_PROBE=ISOLATED-WINE-NETWORK-NONE
wine 'C:\lab\Snug.CaptureProbe.exe' --isolated-vm 'C:\lab\results' >rich.log 2>&1
wine 'C:\lab\Snug.CaptureProbe.exe' --isolated-vm 'C:\lab\results-text' --text-box >text.log 2>&1
~~~

两次命令分别执行，任一失败仍可检查另一次的结果。比较各自的 report.json 与日志。Wine 对 UI Automation 的支持可能不全。此次本机 ARM64 与 x64 在 Wine 和 Xvfb 中都通过了两项像素核对、四项取消、密码和焦点变化保护。RichTextBox 的三项取词检查均超时。ARM64 的普通 TextBox 可查询焦点，但日志显示 Wine 尚未实现 uiautomationcore.dll.UiaGetPatternProvider，无法取得 TextPattern。Windows 原生验收仍需在 Windows 中执行。

**空选区的判定**　即使前两次读取失败，探针也会执行 empty。它先检查光标位置和零选区长度，再要求 UI Automation 明确支持选区、没有非空范围且焦点未变。本轮还须在同一窗口、进程和输入控件中通过 selected 与 changed。任一对照失败、接口不可用、失焦或读取超时，empty 均记为失败。其余用例继续执行。

**读取中途改选**　应用只读取一次选中文字，再通过同一个 TextPattern 获取当前选区，逐个比较范围。选区清空、改选或无法核实都会取消取词。changed 用例验证两次独立操作之间改选后能读到新内容。读取中途的范围变化、失焦和超时由离线单元测试单独覆盖。

## 每次运行的 11 项检查

| 报告项 | 通过条件 |
| --- | --- |
| cancel-escape | 拖动中按 Esc 取消，迟到的鼠标抬起消息无效 |
| cancel-right | 拖动中右键取消，选区为空 |
| cancel-capture-loss | 失去鼠标捕获时取消 |
| cancel-tiny | 过窄的选区取消 |
| quick-drag | 在同一次消息处理期间按下和抬起，矩形与全部像素吻合 |
| reverse-drag | 反向拖动得到相同的矩形和像素 |
| selected | 只取得选中的中文、表情和希腊字母，无两侧文本 |
| changed | 同一文本控件改变选区后取得第二段 |
| empty | 同一控件的 selected 和 changed 均通过，明确识别为空选区 |
| password | 确认合成密码框内已全选，仅核对位置和长度，明确触发密码区域保护 |
| focus-changed | 焦点子控件变化后拒绝旧请求 |

程序只向本进程框选层发送窗口消息。验证合成画布的位置、大小及可见性后才调用截图入口，逐一比较 PNG 中的 192 × 112 个像素。取消路线不取像素。另一进程运行同一份测试程序，只对已验证的合成父窗口和指定控件调用应用的取词逻辑，沿用两秒超时。

测试不注册全局快捷键，不发送全局键鼠输入，也不读取或写入剪贴板。报告只记录用例、测试环境、状态和诊断，不保存选中文字或截图。实际快捷键、WebView2 和正式程序的联动另由桌面端到端测试覆盖。

退出码 0 表示全部通过，1 表示至少一项失败或测试未完成，64 表示环境或参数不符合要求。每项完成后都会刷新 report.json。检查 complete 为 true 且 failed 为 0，再将本次运行视为完整通过。
